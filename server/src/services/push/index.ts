// Push (GLOSSARY): an extra delivery channel for Notifications, sent to the recipient's
// Push Devices through the browsers' push services (Web Push, VAPID).
// Callers know five things: store or remove this device's subscription, read or change
// the account's Push Categories, read the app icon badge count, and "deliver this source
// to its recipient" (run from the push-delivery job). A source is a Notification, a
// human-written private message, or a test Push the user asked for from Settings (to
// one of their own devices).
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import dbPool from "../../utils/db";
import { resolveLocale } from "../../utils/i18n";
import { reportFailure } from "../../utils/failureReporter";
import {
  PUSH_CATEGORIES as ALL_PUSH_CATEGORIES,
  pushCategory,
  type PushCategory as AnyPushCategory,
} from "./category";
import {
  createWebPushSender,
  PushSendError,
  type PushSender,
  type PushSubscriptionKeys,
  type VapidConfig,
} from "./sender";
import {
  messagePushText,
  notificationPushText,
  pushUrl,
  testPushText,
} from "./text";
import { displayNameSql } from "../../utils/displayName";
import { loadConversationMask, presentMessage } from "../orgConversation";

export { PushSendError };
export type { PushSender, PushSubscriptionKeys };

/**
 * What a Push is about: a stored Notification, a human-written private message for one
 * of its recipients (system messages in a conversation are never pushed), or a test
 * Push to one device of the user (by its endpoint), which is no Notification and
 * ignores Push Categories
 */
export type PushSource =
  | { kind: "notification"; notificationId: number }
  | { kind: "message"; messageId: number; recipientId: number }
  | { kind: "test"; userId: number; endpoint: string };

/** What the service worker receives (client/public/sw.js) */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  /** The app icon badge: the recipient's unread Notifications plus unread conversations */
  badge: number;
}

type PushContent = Omit<PushPayload, "badge">;

// Push services the browsers use. The worker POSTs to a stored endpoint, so an endpoint
// anywhere else (an internal address, say) is refused when it is stored.
const PUSH_SERVICE_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge on Android, Samsung Internet
  /^jmt\d+\.google\.com$/, // Chromium builds without Google API keys
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/, // Firefox
  /^[a-z0-9-]+\.push\.apple\.com$/, // Safari, iOS home-screen apps
  /^[a-z0-9-]+\.notify\.windows\.com$/, // Edge on Windows
];

function isPushServiceEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.port === "" &&
      url.username === "" &&
      url.password === "" &&
      PUSH_SERVICE_HOSTS.some((host) => host.test(url.hostname))
    );
  } catch {
    return false;
  }
}

function base64UrlBytes(bytes: number) {
  return z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .refine((value) => Buffer.from(value, "base64url").length === bytes);
}

/** A browser's PushSubscription.toJSON() */
export const PushSubscriptionSchema = z.object({
  endpoint: z.string().max(1024).refine(isPushServiceEndpoint),
  keys: z.object({
    p256dh: base64UrlBytes(65),
    auth: base64UrlBytes(16),
  }),
});

function vapidConfig(env: NodeJS.ProcessEnv = process.env): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}

/** The key browsers subscribe with; null when Push is not configured (no VAPID keys) */
export function pushPublicKey(): string | null {
  return vapidConfig()?.publicKey ?? null;
}

/** Stores this device for the user; a device another account used is re-bound to this one */
export async function registerPushDevice(
  userId: number,
  subscription: PushSubscriptionKeys,
  userAgent: string | null,
  db: Pool | PoolConnection = dbPool,
): Promise<void> {
  await db.execute(
    `INSERT INTO push_devices (user_id, endpoint, p256dh, auth, user_agent)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       user_id = VALUES(user_id),
       p256dh = VALUES(p256dh),
       auth = VALUES(auth),
       user_agent = VALUES(user_agent)`,
    [
      userId,
      subscription.endpoint,
      subscription.keys.p256dh,
      subscription.keys.auth,
      userAgent?.slice(0, 255) || null,
    ],
  );
}

/** Removes this device from the user's Push Devices; another account's device is left alone */
export async function removePushDevice(
  userId: number,
  endpoint: string,
): Promise<void> {
  await dbPool.execute(
    "DELETE FROM push_devices WHERE endpoint = ? AND user_id = ?",
    [endpoint, userId],
  );
}

/** Removes every Push Device of the user, inside the caller's transaction */
export async function removeAllPushDevices(
  connection: PoolConnection,
  userId: number,
): Promise<void> {
  await connection.execute("DELETE FROM push_devices WHERE user_id = ?", [
    userId,
  ]);
}

/** Whether this device (by its endpoint) is one of the user's Push Devices */
export async function ownsPushDevice(
  userId: number,
  endpoint: string,
): Promise<boolean> {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT 1 FROM push_devices WHERE endpoint = ? AND user_id = ?",
    [endpoint, userId],
  );
  return rows.length > 0;
}

/** Push Categories (GLOSSARY) a user can turn off; system announcements always push */
export type PushCategory = Exclude<AnyPushCategory, "system">;
export const PUSH_CATEGORIES = ALL_PUSH_CATEGORIES.filter(
  (category): category is PushCategory => category !== "system",
);
export type PushPreferences = Record<PushCategory, boolean>;

/** What an account receives until it changes something: everything except likes */
const DEFAULT_PUSH_PREFERENCES: PushPreferences = {
  messages: true,
  weaves: true,
  comments: true,
  likes: false,
  orders: true,
  organisation: true,
};

/** A change to some categories; the ones left out keep their value */
export const PushPreferencesChangeSchema = z
  .object(
    Object.fromEntries(
      PUSH_CATEGORIES.map((category) => [category, z.boolean().optional()]),
    ) as Record<PushCategory, z.ZodOptional<z.ZodBoolean>>,
  )
  .strict()
  .refine((change) => Object.values(change).some((v) => v !== undefined));

export type PushPreferencesChange = Partial<PushPreferences>;

/** Whether the recipient lets a Push of this category through */
function allows(preferences: PushPreferences, category: AnyPushCategory) {
  return category === "system" || preferences[category];
}

// The pool casts TINYINT(1) to boolean, a NULL included (false), so a missing row is
// told apart by its key, not by the columns
type PreferenceColumns = Record<PushCategory, boolean> & {
  preferences_user_id: number | null;
};

const PREFERENCE_COLUMNS = [
  "p.user_id AS preferences_user_id",
  ...PUSH_CATEGORIES.map((c) => `p.${c}`),
].join(", ");

// No stored row means the defaults
function preferencesFrom(row: PreferenceColumns | undefined): PushPreferences {
  if (!row || row.preferences_user_id === null) {
    return { ...DEFAULT_PUSH_PREFERENCES };
  }
  return Object.fromEntries(
    PUSH_CATEGORIES.map((category) => [category, Boolean(row[category])]),
  ) as PushPreferences;
}

/** The account's Push Categories */
export async function pushPreferences(
  userId: number,
): Promise<PushPreferences> {
  const [rows] = await dbPool.execute<(RowDataPacket & PreferenceColumns)[]>(
    `SELECT ${PREFERENCE_COLUMNS} FROM push_preferences p WHERE p.user_id = ?`,
    [userId],
  );
  return preferencesFrom(rows[0]);
}

/** Changes some of the account's Push Categories and returns all of them */
export async function updatePushPreferences(
  userId: number,
  change: PushPreferencesChange,
): Promise<PushPreferences> {
  const categories = PUSH_CATEGORIES.filter((c) => change[c] !== undefined);
  if (categories.length > 0) {
    // A new row starts from the defaults (the column defaults), then takes the change
    await dbPool.execute(
      `INSERT INTO push_preferences (user_id, ${categories.join(", ")})
       VALUES (?, ${categories.map(() => "?").join(", ")})
       ON DUPLICATE KEY UPDATE ${categories
         .map((c) => `${c} = VALUES(${c})`)
         .join(", ")}`,
      [userId, ...categories.map((c) => change[c] === true)],
    );
  }
  return pushPreferences(userId);
}

interface DeviceRow extends RowDataPacket {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface NotificationRow extends RowDataPacket, PreferenceColumns {
  recipient_id: number;
  type: string;
  title: string;
  content: string;
  params: Record<string, unknown> | null;
  link: string | null;
  locale: string | null;
}

/** Who a Push goes to and what it says; `endpoint` limits it to that one device */
interface Push {
  recipientId: number;
  payload: PushContent;
  endpoint?: string;
}

async function notificationPush(notificationId: number): Promise<Push | null> {
  const [rows] = await dbPool.execute<NotificationRow[]>(
    `SELECT n.recipient_id, n.type, n.title, n.content, n.params, n.link, u.locale,
       ${PREFERENCE_COLUMNS}
     FROM notifications n
     JOIN users u ON u.id = n.recipient_id
     LEFT JOIN push_preferences p ON p.user_id = n.recipient_id
     WHERE n.id = ?`,
    [notificationId],
  );
  const row = rows[0];
  if (!row) return null;
  // An unknown type is pushed like a system announcement rather than dropped
  const category = pushCategory({ kind: "notification", type: row.type });
  if (!allows(preferencesFrom(row), category)) return null;
  const locale = resolveLocale(row.locale);
  const { title, body } = notificationPushText(row, locale);
  return {
    recipientId: row.recipient_id,
    payload: { title, body, url: pushUrl(row.link, locale) },
  };
}

interface MessageRow extends RowDataPacket, PreferenceColumns {
  conversation_id: number;
  sender_id: number;
  sender_name: string;
  content: string;
  image_count: number;
  locale: string | null;
}

async function messagePush(
  messageId: number,
  recipientId: number,
): Promise<Push | null> {
  // Only human-written messages, and only to the other participant of the conversation
  const [rows] = await dbPool.execute<MessageRow[]>(
    `SELECT m.conversation_id, m.sender_id, m.content,
            ${displayNameSql("s", "sp")} AS sender_name, r.locale,
            (SELECT COUNT(*) FROM message_attachments a
             WHERE a.message_id = m.id AND a.file_type = 'image') AS image_count,
            ${PREFERENCE_COLUMNS}
     FROM messages m
     JOIN conversation_users cu
       ON cu.conversation_id = m.conversation_id AND cu.user_id = ?
     JOIN users r ON r.id = cu.user_id
     JOIN users s ON s.id = m.sender_id
     LEFT JOIN user_profiles sp ON sp.user_id = s.id
     LEFT JOIN push_preferences p ON p.user_id = cu.user_id
     WHERE m.id = ? AND m.message_type = 'text' AND m.sender_id <> cu.user_id`,
    [recipientId, messageId],
  );
  const row = rows[0];
  if (!row) return null;
  if (!allows(preferencesFrom(row), pushCategory({ kind: "message" }))) {
    return null;
  }
  // The sender as the recipient sees it in the conversation, masked like `new_message` (#140)
  const mask = await loadConversationMask(
    dbPool,
    recipientId,
    row.conversation_id,
  );
  const shown = presentMessage(
    { sender_id: row.sender_id, sender_name: row.sender_name },
    mask,
  );
  const locale = resolveLocale(row.locale);
  const { title, body } = messagePushText(
    {
      senderName: shown.sender_name ?? row.sender_name,
      content: row.content,
      hasImage: Number(row.image_count) > 0,
    },
    locale,
  );
  return {
    recipientId,
    payload: {
      title,
      body,
      url: pushUrl(`/messages/${row.conversation_id}`, locale),
    },
  };
}

interface LocaleRow extends RowDataPacket {
  locale: string | null;
}

async function testPush(
  userId: number,
  endpoint: string,
): Promise<Push | null> {
  const [rows] = await dbPool.execute<LocaleRow[]>(
    "SELECT locale FROM users WHERE id = ?",
    [userId],
  );
  if (!rows[0]) return null;
  const locale = resolveLocale(rows[0].locale);
  return {
    recipientId: userId,
    endpoint,
    payload: { ...testPushText(locale), url: pushUrl("/settings", locale) },
  };
}

function pushOf(source: PushSource): Promise<Push | null> {
  switch (source.kind) {
    case "message":
      return messagePush(source.messageId, source.recipientId);
    case "notification":
      return notificationPush(source.notificationId);
    case "test":
      return testPush(source.userId, source.endpoint);
  }
}

interface BadgeRow extends RowDataPacket {
  badge: number | string;
}

/**
 * The app icon badge: unread Notifications plus conversations with a message from
 * someone else after the user's last read one (messageService.getUserConversations).
 * Every Push carries it, and the open app reads it after each read.
 */
export async function appBadgeCount(userId: number): Promise<number> {
  const [rows] = await dbPool.execute<BadgeRow[]>(
    `SELECT
       (SELECT COUNT(*) FROM notifications
        WHERE recipient_id = ? AND is_read = 0)
       +
       (SELECT COUNT(*) FROM conversation_users cu
        WHERE cu.user_id = ?
          AND EXISTS (
            SELECT 1 FROM messages m
            WHERE m.conversation_id = cu.conversation_id
              AND m.sender_id <> cu.user_id
              AND (cu.last_read_message_id IS NULL
                   OR m.id > cu.last_read_message_id)
          )) AS badge`,
    [userId, userId],
  );
  return Number(rows[0]?.badge ?? 0);
}

export interface PushDeliveryResult {
  sent: number;
  removed: number;
  failed: number;
}

const GONE = new Set([404, 410]);

let defaultSender: PushSender | null | undefined;

function senderFromEnv(): PushSender | null {
  if (defaultSender === undefined) {
    const vapid = vapidConfig();
    defaultSender = vapid ? createWebPushSender(vapid) : null;
  }
  return defaultSender;
}

/**
 * Sends the source to every Push Device of its recipient (a test Push: to its one
 * device, if the user still has it), unless the recipient turned its Push Category off
 * (system announcements and test Pushes always go). A device whose subscription
 * the push service reports gone (404/410) is removed. Throws when no device accepted
 * it and at least one failed for another reason, so the job retries without sending
 * a duplicate to a device that already has it.
 */
export async function deliverPush(
  source: PushSource,
  { sender = senderFromEnv() }: { sender?: PushSender | null } = {},
): Promise<PushDeliveryResult> {
  const result: PushDeliveryResult = { sent: 0, removed: 0, failed: 0 };
  if (!sender) return result;

  const push = await pushOf(source);
  if (!push) return result;

  // A test Push goes to its one device only
  const onlyDevice = push.endpoint === undefined ? "" : " AND endpoint = ?";
  const [devices] = await dbPool.execute<DeviceRow[]>(
    `SELECT id, endpoint, p256dh, auth FROM push_devices WHERE user_id = ?${onlyDevice}`,
    push.endpoint === undefined
      ? [push.recipientId]
      : [push.recipientId, push.endpoint],
  );

  if (devices.length === 0) return result;
  // Counted at delivery time, so a Push queued before the user read something is not stale
  const payload = JSON.stringify({
    ...push.payload,
    badge: await appBadgeCount(push.recipientId),
  } satisfies PushPayload);

  // Bookkeeping after a send must not fail the job: a retry would resend to devices that have it
  const bookkeeping = (deviceId: number, write: () => Promise<unknown>) =>
    write().catch((error: unknown) =>
      reportFailure("PUSH_DEVICE_UPDATE_FAILED", error, { deviceId }),
    );

  await Promise.all(
    devices.map(async (device) => {
      try {
        await sender.send(
          {
            endpoint: device.endpoint,
            keys: { p256dh: device.p256dh, auth: device.auth },
          },
          payload,
        );
      } catch (error) {
        if (error instanceof PushSendError && GONE.has(error.statusCode ?? 0)) {
          result.removed += 1;
          await bookkeeping(device.id, () =>
            dbPool.execute(
              "DELETE FROM push_devices WHERE id = ? AND endpoint = ?",
              [device.id, device.endpoint],
            ),
          );
          return;
        }
        result.failed += 1;
        reportFailure("PUSH_SEND_FAILED", error, {
          source,
          deviceId: device.id,
        });
        return;
      }
      result.sent += 1;
      await bookkeeping(device.id, () =>
        dbPool.execute(
          "UPDATE push_devices SET last_used_at = NOW() WHERE id = ?",
          [device.id],
        ),
      );
    }),
  );

  if (result.sent === 0 && result.failed > 0) {
    // Each device's error is already reported above
    throw new Error(
      `Push delivery failed on every device (${result.failed} failed)`,
    );
  }
  return result;
}

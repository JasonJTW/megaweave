// Push (GLOSSARY): an extra delivery channel for Notifications, sent to the recipient's
// Push Devices through the browsers' push services (Web Push, VAPID).
// Callers know four things: store or remove this device's subscription, read or change
// the account's Push Categories, and "deliver this source to its recipient" (run from
// the push-delivery job).
import type { RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import dbPool from "../../utils/db";
import { resolveLocale } from "../../utils/i18n";
import { reportFailure } from "../../utils/failureReporter";
import type { NOTIFICATION_TYPES } from "../../utils/notificationTypes";
import {
  createWebPushSender,
  PushSendError,
  type PushSender,
  type PushSubscriptionKeys,
  type VapidConfig,
} from "./sender";
import { notificationPushText, notificationPushUrl } from "./text";

export { PushSendError };
export type { PushSender, PushSubscriptionKeys };

/** What a Push is about. Only Notifications for now; private messages come later (#321) */
export type PushSource = { kind: "notification"; notificationId: number };

/** What the service worker receives (client/public/sw.js) */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
}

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
): Promise<void> {
  await dbPool.execute(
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

/** Push Categories (GLOSSARY) a user can turn off; system announcements always push */
export const PUSH_CATEGORIES = [
  "messages",
  "weaves",
  "comments",
  "likes",
  "orders",
  "organisation",
] as const;

export type PushCategory = (typeof PUSH_CATEGORIES)[number];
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

// null: a system announcement, always pushed
const NOTIFICATION_CATEGORY: Record<
  (typeof NOTIFICATION_TYPES)[number],
  PushCategory | null
> = {
  LIKE: "likes",
  COMMENT: "comments",
  COMMENT_REPLY: "comments",
  WEAVE_REQUESTED: "weaves",
  WEAVE_APPROVED: "weaves",
  WEAVE_DECLINED: "weaves",
  WEAVE_WITHDRAWN: "weaves",
  WEAVE_CANCELLED: "weaves",
  WEAVE_CONFIRMED: "weaves",
  WEAVE_COMPLETED: "weaves",
  ORDER_UPDATE: "orders",
  ORG_HANDOVER: "organisation",
  SYSTEM: null,
};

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

async function notificationPush(
  notificationId: number,
): Promise<{ recipientId: number; payload: PushPayload } | null> {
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
  const category =
    NOTIFICATION_CATEGORY[row.type as keyof typeof NOTIFICATION_CATEGORY];
  // An unknown type is pushed like a system announcement rather than dropped
  if (category && !preferencesFrom(row)[category]) return null;
  const locale = resolveLocale(row.locale);
  const { title, body } = notificationPushText(row, locale);
  return {
    recipientId: row.recipient_id,
    payload: { title, body, url: notificationPushUrl(row.link, locale) },
  };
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
 * Sends the source to every Push Device of its recipient, unless the recipient turned
 * its Push Category off (system announcements always go). A device whose subscription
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

  const push = await notificationPush(source.notificationId);
  if (!push) return result;

  const [devices] = await dbPool.execute<DeviceRow[]>(
    "SELECT id, endpoint, p256dh, auth FROM push_devices WHERE user_id = ?",
    [push.recipientId],
  );
  const payload = JSON.stringify(push.payload);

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

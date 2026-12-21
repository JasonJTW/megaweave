// Push (GLOSSARY): an extra delivery channel for Notifications, sent to the recipient's
// Push Devices through the browsers' push services (Web Push, VAPID).
// Callers know three things: store or remove this device's subscription, and
// "deliver this source to its recipient" (run from the push-delivery job). A source is a
// Notification or a human-written private message.
import type { RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import dbPool from "../../utils/db";
import { resolveLocale } from "../../utils/i18n";
import { reportFailure } from "../../utils/failureReporter";
import {
  createWebPushSender,
  PushSendError,
  type PushSender,
  type PushSubscriptionKeys,
  type VapidConfig,
} from "./sender";
import { messagePushText, notificationPushText, pushUrl } from "./text";
import { displayNameSql } from "../../utils/displayName";
import { loadConversationMask, presentMessage } from "../orgConversation";

export { PushSendError };
export type { PushSender, PushSubscriptionKeys };

/**
 * What a Push is about: a stored Notification, or a human-written private message
 * for one of its recipients (system messages in a conversation are never pushed)
 */
export type PushSource =
  | { kind: "notification"; notificationId: number }
  | { kind: "message"; messageId: number; recipientId: number };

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

interface DeviceRow extends RowDataPacket {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface NotificationRow extends RowDataPacket {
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
    `SELECT n.recipient_id, n.type, n.title, n.content, n.params, n.link, u.locale
     FROM notifications n
     JOIN users u ON u.id = n.recipient_id
     WHERE n.id = ?`,
    [notificationId],
  );
  const row = rows[0];
  if (!row) return null;
  const locale = resolveLocale(row.locale);
  const { title, body } = notificationPushText(row, locale);
  return {
    recipientId: row.recipient_id,
    payload: { title, body, url: pushUrl(row.link, locale) },
  };
}

interface MessageRow extends RowDataPacket {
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
): Promise<{ recipientId: number; payload: PushPayload } | null> {
  // Only human-written messages, and only to the other participant of the conversation
  const [rows] = await dbPool.execute<MessageRow[]>(
    `SELECT m.conversation_id, m.sender_id, m.content,
            ${displayNameSql("s", "sp")} AS sender_name, r.locale,
            (SELECT COUNT(*) FROM message_attachments a
             WHERE a.message_id = m.id AND a.file_type = 'image') AS image_count
     FROM messages m
     JOIN conversation_users cu
       ON cu.conversation_id = m.conversation_id AND cu.user_id = ?
     JOIN users r ON r.id = cu.user_id
     JOIN users s ON s.id = m.sender_id
     LEFT JOIN user_profiles sp ON sp.user_id = s.id
     WHERE m.id = ? AND m.message_type = 'text' AND m.sender_id <> cu.user_id`,
    [recipientId, messageId],
  );
  const row = rows[0];
  if (!row) return null;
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

function pushOf(source: PushSource) {
  return source.kind === "message"
    ? messagePush(source.messageId, source.recipientId)
    : notificationPush(source.notificationId);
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
 * Sends the source to every Push Device of its recipient. A device whose subscription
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

// The one seam of the Push module that varies: handing an encrypted, VAPID-signed
// message to a push service. Production uses `web-push`; tests use a recording fake.
import type https from "node:https";
import webpush from "web-push";

export interface PushSubscriptionKeys {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** The push service refused the message; `statusCode` 404/410 means the subscription is gone */
export class PushSendError extends Error {
  constructor(
    message: string,
    readonly statusCode: number | null,
  ) {
    super(message);
    this.name = "PushSendError";
  }
}

export interface PushSender {
  /** Resolves once the push service accepted the message; rejects with PushSendError otherwise */
  send(subscription: PushSubscriptionKeys, payload: string): Promise<void>;
}

// A Push that waits longer than a day is stale: the in-app Notification still has it
const TTL_SECONDS = 24 * 60 * 60;
const REQUEST_TIMEOUT_MS = 10_000;

export function createWebPushSender(
  vapid: VapidConfig,
  // Tests point the sender at a local HTTPS endpoint with a self-signed certificate
  { agent }: { agent?: https.Agent } = {},
): PushSender {
  return {
    async send(subscription, payload) {
      try {
        await webpush.sendNotification(subscription, payload, {
          vapidDetails: vapid,
          TTL: TTL_SECONDS,
          timeout: REQUEST_TIMEOUT_MS,
          ...(agent ? { agent } : {}),
        });
      } catch (error) {
        if (error instanceof webpush.WebPushError) {
          throw new PushSendError(
            `Push service answered ${error.statusCode}`,
            error.statusCode,
          );
        }
        throw new PushSendError(
          error instanceof Error ? error.message : String(error),
          null,
        );
      }
    },
  };
}

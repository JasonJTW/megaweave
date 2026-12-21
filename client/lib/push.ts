import { api } from "./api";
import { pushState, type PushState } from "@/utils/pushState";

//* 這台裝置的推播（Push）：service worker、瀏覽器的 PushSubscription 與 server 的 Push Device 保持一致
//* - 開啟：在點擊當下先要通知權限（iOS 只接受使用者手勢裡的請求），再訂閱、存到 server
//* - 關閉、登出：先從 server 移除這台裝置，再取消瀏覽器的訂閱

const SERVICE_WORKER_URL = "/sw.js";

let publicKey: Promise<string | null> | null = null;

function fetchPublicKey(): Promise<string | null> {
  publicKey ??= api<{ publicKey: string | null }>("/api/push/public-key")
    .then((res) => res.publicKey)
    .catch(() => {
      publicKey = null; // Retry on the next call
      return null;
    });
  return publicKey;
}

function supportsServiceWorker(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator;
}

/** Registers the Push service worker (public/sw.js); called once from the app layout */
export function registerPushServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!supportsServiceWorker()) return Promise.resolve(null);
  return navigator.serviceWorker
    .register(SERVICE_WORKER_URL, { scope: "/", updateViaCache: "none" })
    .catch((error: unknown) => {
      console.warn("Service worker registration failed:", error);
      return null;
    });
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!supportsServiceWorker()) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager?.getSubscription()) ?? null;
}

/** iPhone or iPad, including iPadOS reporting a desktop Mac user agent */
export function isIOS(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function isStandalone(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** This device's Push state (utils/pushState) */
export async function readPushState(): Promise<PushState> {
  const hasNotification = typeof Notification !== "undefined";
  return pushState({
    configured: Boolean(await fetchPublicKey()),
    serviceWorker: supportsServiceWorker(),
    pushManager: typeof PushManager !== "undefined",
    notification: hasNotification,
    permission: hasNotification ? Notification.permission : null,
    ios: isIOS(),
    standalone: isStandalone(),
    subscribed: Boolean(await currentSubscription().catch(() => null)),
  });
}

//* Safari 只收 BufferSource，不收 base64url 字串
function keyBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function saveDevice(subscription: PushSubscription): Promise<unknown> {
  return api("/api/push/devices", {
    method: "PUT",
    body: subscription.toJSON(),
  });
}

type PushStateListener = (state: PushState) => void;
const stateListeners = new Set<PushStateListener>();

/**
 * Calls the listener with the new state each time Push is turned on or off on this
 * device, from wherever (Settings, the invitation card), so every view showing it
 * agrees; returns the unsubscribe.
 */
export function onPushStateChange(listener: PushStateListener): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

async function announce(state: Promise<PushState>): Promise<PushState> {
  const next = await state;
  stateListeners.forEach((listener) => listener(next));
  return next;
}

/**
 * Turns Push on for this device. Call straight from the tap: the permission request
 * comes first, before any other await. Resolves with the resulting state ("denied"
 * when the user refused); rejects when subscribing or saving failed.
 */
export async function enablePush(): Promise<PushState> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return announce(readPushState());

  const key = await fetchPublicKey();
  if (!key) return announce(readPushState());
  // Without a registered worker, serviceWorker.ready never settles: fail instead
  if (!(await registerPushServiceWorker())) {
    throw new Error("Push service worker registration failed");
  }
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(key),
  });
  try {
    await saveDevice(subscription);
  } catch (error) {
    // Not stored: don't leave a subscription the server can't deliver to
    await subscription.unsubscribe().catch(() => false);
    throw error;
  }
  return announce(readPushState());
}

async function removeDevice(subscription: PushSubscription): Promise<void> {
  try {
    await api("/api/push/devices", {
      method: "DELETE",
      body: { endpoint: subscription.endpoint },
    });
  } finally {
    // Even if the server call failed, an unsubscribed endpoint stops receiving: the
    // push service answers 410 and the server removes the device on the next Push
    await subscription.unsubscribe().catch(() => false);
  }
}

/** Turns Push off for this device only; rejects when the server call failed */
export async function disablePush(): Promise<PushState> {
  const subscription = await currentSubscription();
  if (subscription) await removeDevice(subscription);
  return announce(readPushState());
}

/** Before logout: this device stops receiving the account's Pushes. Never throws */
export async function releasePushDevice(): Promise<void> {
  try {
    const subscription = await currentSubscription();
    if (subscription) await removeDevice(subscription);
  } catch (error) {
    console.warn("Failed to remove this device's Push subscription:", error);
  }
}

/**
 * After sign-in: a device that still has a subscription is bound to the signed-in
 * account, so it never keeps receiving a previous account's Pushes (e.g. one whose
 * session expired without a logout). When binding fails the subscription is dropped
 * instead: the push service then answers 410 and the server removes the device, so
 * the previous account's Pushes stop either way. Never throws.
 */
export async function bindPushDeviceToUser(): Promise<void> {
  let subscription: PushSubscription | null = null;
  try {
    if (typeof Notification === "undefined") return;
    if (Notification.permission !== "granted") return;
    subscription = await currentSubscription();
    if (subscription) await saveDevice(subscription);
  } catch (error) {
    console.warn("Failed to bind this device's Push subscription:", error);
    await subscription?.unsubscribe().catch(() => false);
  }
}

/** The account's Push Categories (server: services/push); system announcements always push */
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

export const PUSH_PREFERENCES_KEY = "/api/push/preferences";

/** Where the Settings page shows the account's Push Categories (its SWR cache) */
export interface PushPreferencesView {
  show(update: (current: PushPreferences | undefined) => PushPreferences): void;
}

// Every request about the preferences goes through one queue, so they reach the server
// in click order and their answers come back in that order too
let queue: Promise<unknown> = Promise.resolve();
let latest = 0;

function enqueue<T>(request: () => Promise<T>): Promise<T> {
  const next = queue.catch(() => {}).then(request);
  queue = next;
  return next;
}

/**
 * Changes some Push Categories: shows the change at once, then saves it. The view ends
 * on what the server stored: the newest save's answer, or, when the newest save fails,
 * the stored preferences read again (an earlier save may have gone through). Rejects
 * when this save failed.
 */
export async function changePushPreferences(
  change: Partial<PushPreferences>,
  view: PushPreferencesView,
): Promise<void> {
  const mine = ++latest;
  view.show((current) => ({ ...current, ...change }) as PushPreferences);
  // An answer only counts while no newer change was made; the newer one brings its own
  const showIfLatest = (stored: PushPreferences) => {
    if (mine === latest) view.show(() => stored);
  };
  try {
    showIfLatest(
      await enqueue(() =>
        api<PushPreferences>(PUSH_PREFERENCES_KEY, {
          method: "PATCH",
          body: change,
        }),
      ),
    );
  } catch (error) {
    if (mine === latest) {
      await enqueue(() => api<PushPreferences>(PUSH_PREFERENCES_KEY))
        .then(showIfLatest)
        .catch(() => {}); // Offline: the next visit loads them again
    }
    throw error;
  }
}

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

/**
 * Asks the server for a test Push to this device only (by its endpoint); tapping it
 * opens Settings. Rejects when this device has no subscription or the server refused
 * (the ApiError carries its code: RATE_LIMITED, PUSH_DEVICE_NOT_FOUND, ...).
 */
export async function sendTestPush(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) throw new Error("This device has no Push subscription");
  await api("/api/push/devices/test", {
    method: "POST",
    body: { endpoint: subscription.endpoint },
  });
}

/**
 * Before logout: this device stops receiving the account's Pushes and drops its badge.
 * The badge then stays clear (unread updates during the logout don't bring it back)
 * until resumeAppBadge, for a logout that failed. Never throws.
 */
export async function releasePushDevice(): Promise<void> {
  badgeHeld = true;
  badgeWritten();
  await applyAppBadge(0);
  try {
    const subscription = await currentSubscription();
    if (subscription) await removeDevice(subscription);
  } catch (error) {
    console.warn("Failed to remove this device's Push subscription:", error);
  }
}

//* App 圖示上的未讀徽章（#327）：未讀 Notification 數＋有未讀訊息的對話數。
//* 每則 Push 帶著 server 算的數字（public/sw.js 設定），App 開著時由這裡跟著已讀更新

/** The badge number: unread Notifications plus conversations with an unread message */
export function appBadgeCount(
  unreadNotifications: number,
  conversations: ReadonlyArray<{ unread_count: number }>,
): number {
  return (
    unreadNotifications + conversations.filter((c) => c.unread_count > 0).length
  );
}

/**
 * The badge number, or null until both unread sources have loaded: a failed first
 * load leaves 0 or an empty list, which is not "nothing unread"
 */
export function appBadgeFrom(
  unreadNotifications: number | undefined,
  conversations: ReadonlyArray<{ unread_count: number }> | undefined,
): number | null {
  if (unreadNotifications === undefined || conversations === undefined) {
    return null;
  }
  return appBadgeCount(unreadNotifications, conversations);
}

type BadgingNavigator = Navigator & {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

//* 每次設定徽章（已讀後重算、登出清除）就加一：在那之前開始的重新載入，結果不再採用。
//* 徽章是所有開著的視窗共用的，所以別的視窗寫入時也加一（BroadcastChannel；沒有就只管自己）
let badgeVersion = 0;
const BADGE_CHANNEL = "megaweave-app-badge";
let badgeChannel: BroadcastChannel | null | undefined;

type BadgeMessage =
  { type: "written" } | { type: "read-start" | "read-end"; id: string };

//* 別的視窗還在送的已讀：重新載入要等它們；視窗中途關掉也不會永遠等（READ_EXPIRY_MS）
const READ_EXPIRY_MS = 10_000;
const remoteReads = new Map<string, ReturnType<typeof setTimeout>>();
let remoteReadsChanged: Array<() => void> = [];

function remoteReadDone(id: string): void {
  const expiry = remoteReads.get(id);
  if (expiry === undefined) return;
  clearTimeout(expiry);
  remoteReads.delete(id);
  const waiters = remoteReadsChanged;
  remoteReadsChanged = [];
  waiters.forEach((wake) => wake());
}

function otherWindows(): BroadcastChannel | null {
  if (badgeChannel !== undefined) return badgeChannel;
  if (typeof BroadcastChannel === "undefined") return (badgeChannel = null);
  const channel = new BroadcastChannel(BADGE_CHANNEL);
  channel.onmessage = (event: MessageEvent) => {
    badgeVersion += 1;
    const message = event.data as Partial<BadgeMessage> | null;
    if (!message || typeof message !== "object" || !("id" in message)) return;
    const id = String(message.id);
    if (message.type === "read-start" && !remoteReads.has(id)) {
      const expiry = setTimeout(() => remoteReadDone(id), READ_EXPIRY_MS);
      (expiry as { unref?: () => void }).unref?.();
      remoteReads.set(id, expiry);
    } else if (message.type === "read-end") {
      remoteReadDone(id);
    }
  };
  // Never keeps a test process (or a worker) alive by itself
  (channel as BroadcastChannel & { unref?: () => void }).unref?.();
  return (badgeChannel = channel);
}

let pushes = 0;
const pendingReads = new Set<Promise<unknown>>();

/**
 * Call with each request that marks Notifications or conversations read. A reload of
 * the badge's counts waits for it, and one already loading when it starts or ends is
 * dropped, since the server may answer from before the read. Returns the request.
 */
export function trackUnreadChange<T>(request: Promise<T>): Promise<T> {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  badgeVersion += 1;
  pendingReads.add(request);
  postToOtherWindows({ type: "read-start", id });
  request
    .finally(() => {
      pendingReads.delete(request);
      badgeVersion += 1;
      postToOtherWindows({ type: "read-end", id });
    })
    .catch(() => {});
  return request;
}

function readsPending(): boolean {
  return pendingReads.size > 0 || remoteReads.size > 0;
}

/** Resolves once no read, in this window or another, is on its way to the server */
export async function unreadSettled(): Promise<void> {
  while (readsPending()) {
    const remoteChange = new Promise<void>((wake) =>
      remoteReadsChanged.push(wake),
    );
    await Promise.race([
      pendingReads.size > 0
        ? Promise.allSettled([...pendingReads])
        : remoteChange,
      remoteChange,
    ]);
  }
}

function postToOtherWindows(message: BadgeMessage): void {
  otherWindows()?.postMessage(message);
}

/** This window writes the badge: reloads started before it, here or in another window, are older */
function badgeWritten(): void {
  badgeVersion += 1;
  postToOtherWindows({ type: "written" });
}
//* 登出中（releasePushDevice 之後）不設徽章；requestedBadge 是視窗最後要的數字，登出失敗時放回
let badgeHeld = false;
let requestedBadge: number | null = null;
let signedOut = false;

/** Shows the count on the app icon (0 clears it); does nothing where the Badging API is missing. Never throws */
export async function showAppBadge(count: number): Promise<void> {
  badgeWritten();
  requestedBadge = count;
  if (badgeHeld) return;
  await applyAppBadge(count);
}

/** Once signed out: clears the badge, also while a logout holds it. Never throws */
export async function clearAppBadge(): Promise<void> {
  badgeWritten();
  requestedBadge = null;
  await applyAppBadge(0);
}

/**
 * The badge follows the session: cleared once signed out is known (a logout, or the
 * app reopening with an expired session), back to the unread counts when signed in.
 * "unknown" (still checking, or the check failed) leaves the badge as it is.
 */
export function followSession(
  status: "unknown" | "signed-in" | "signed-out",
): void {
  signedOut = status === "signed-out";
  if (status === "signed-out") void clearAppBadge();
  else if (status === "signed-in") resumeAppBadge();
}

/** After a logout that failed (still signed in): shows the latest count again */
export function resumeAppBadge(): void {
  if (!badgeHeld) return;
  badgeHeld = false;
  if (requestedBadge !== null) void showAppBadge(requestedBadge);
}

async function applyAppBadge(count: number): Promise<void> {
  if (typeof navigator === "undefined") return;
  const nav = navigator as BadgingNavigator;
  try {
    if (count > 0) await nav.setAppBadge?.(count);
    else await nav.clearAppBadge?.();
  } catch {
    // The badge is a hint: a browser that refuses it (no permission, say) changes nothing else
  }
}

/** What public/sw.js posts to open windows after it set the badge from a Push */
const APP_BADGE_SET = "app-badge-set";

/**
 * Calls the listener each time the service worker set the badge from a Push, whose
 * count may be older than what this window shows; returns the unsubscribe.
 */
export function onAppBadgeSet(listener: () => void): () => void {
  otherWindows(); // Hear the other windows' reads and writes from the start
  if (!supportsServiceWorker()) return () => {};
  const container = navigator.serviceWorker;
  if (typeof container?.addEventListener !== "function") return () => {};
  const handle = (event: MessageEvent) => {
    const data: unknown = event.data;
    if (
      data &&
      typeof data === "object" &&
      (data as { type?: unknown }).type === APP_BADGE_SET
    ) {
      listener();
    }
  };
  container.addEventListener("message", handle);
  return () => container.removeEventListener("message", handle);
}

/** Fresh unread counts for the badge; null when they couldn't be loaded */
export type LoadUnread = () => Promise<{
  unreadNotifications: number;
  conversations: ReadonlyArray<{ unread_count: number }>;
} | null>;

/**
 * After the service worker set the badge from a Push: loads the unread counts again
 * and shows them. The window's cached counts can be older than the Push (a new
 * conversation isn't in the cached list yet), so they are never put back as they are;
 * when loading fails the Push's badge stays, and a result that arrives after the
 * window showed a newer count (showAppBadge) is dropped. While a logout holds the
 * badge it only clears what the Push set; signed out, it clears it once
 * stillSignedOut confirms with the server. Never throws.
 */
export async function reconcileAppBadge(
  load: LoadUnread | null,
  stillSignedOut: () => Promise<boolean> = async () => false,
): Promise<void> {
  // Logging out: the Push's badge belongs to the account being signed out
  if (badgeHeld) {
    badgeWritten();
    await applyAppBadge(0);
    return;
  }
  // Signed out here, but the badge is shared by every window: another one may have
  // signed in since, so the server confirms first. Unconfirmed, the badge stays
  if (signedOut) {
    let confirmed = false;
    try {
      confirmed = await stillSignedOut();
    } catch {
      // Can't tell: leave the Push's badge
    }
    if (confirmed && signedOut) {
      badgeWritten();
      await applyAppBadge(0);
    }
    return;
  }
  // Signed in, counts not loaded yet: their first load sets the badge
  if (!load) return;
  otherWindows(); // Listen from now on: another window's write makes this reload older
  // A newer Push makes the reloads of older ones stale, even if its own reload fails
  const push = ++pushes;
  // A read still on its way to the server would come back unread: wait for it
  if (readsPending()) await unreadSettled();
  // A newer Push, or a logout or sign-out while it waited
  if (push !== pushes || badgeHeld || signedOut) return;
  const version = badgeVersion;
  let unread: Awaited<ReturnType<LoadUnread>> = null;
  try {
    unread = await load();
  } catch (error) {
    console.warn(
      "Failed to reload the unread counts for the app badge:",
      error,
    );
  }
  // The window showed a newer count meanwhile (a read, the logout): this one is older
  if (unread && badgeVersion === version && push === pushes) {
    badgeWritten();
    await applyAppBadge(
      appBadgeCount(unread.unreadNotifications, unread.conversations),
    );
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

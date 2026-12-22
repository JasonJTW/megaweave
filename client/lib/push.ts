import { api } from "./api";
import { ApiError } from "./apiError";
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
 * The badge then stays clear, in every open window (they share the session), until
 * the outcome is known: followSession(false) once signed out, cancelLogout when the
 * logout failed. Never throws.
 */
export async function releasePushDevice(): Promise<void> {
  tellOtherWindows({ type: SIGNING_OUT });
  startLogout();
  try {
    const subscription = await currentSubscription();
    if (subscription) await removeDevice(subscription);
  } catch (error) {
    console.warn("Failed to remove this device's Push subscription:", error);
  }
}

//* App 圖示上的未讀徽章（#327）：數字只來自 server（GET /api/push/badge，跟每則 Push 帶的一樣）。
//* Push 到達時由 public/sw.js 設定；App 開著時，已讀成功、回到視窗、別的視窗讀了東西、
//* 或 Push 設了徽章之後，都向 server 重新拿數字（syncAppBadge）。數字短暫偏多可以接受，
//* 下一次同步會修正；登出後絕不顯示。

type BadgingNavigator = Navigator & {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

/** The newest sync: the answer to an older one is dropped */
let syncs = 0;
/** Signed out as far as this window knows: the badge was cleared and nothing syncs */
let signedOut = false;
/** A logout is running here or in another window: anything that sets the badge is undone */
let loggingOut = false;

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

function syncing(): boolean {
  return !signedOut && !loggingOut;
}

/**
 * Sets the app icon badge to the server's count (0 clears it; so does a 401). Does
 * nothing while signed out or logging out: the badge was cleared then. An answer that
 * arrives after a newer sync started, or after either began, changes nothing; a failed
 * request leaves the badge as it is. Never throws.
 */
export async function syncAppBadge(): Promise<void> {
  const mine = ++syncs;
  if (!syncing()) return;
  let badge: number;
  try {
    ({ badge } = await api<{ badge: number }>("/api/push/badge"));
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) return;
    badge = 0;
  }
  if (mine !== syncs || !syncing()) return;
  await applyAppBadge(badge);
}

//* 所有開著的視窗共用一個徽章與 session：
//* - changed：讀了東西，其他視窗重新同步並重載自己的未讀數
//* - signing-out：開始登出，其他視窗也暫停（還在路上的同步不採用、Push 設的徽章立刻清掉）
//* - session：server 確認過的登入狀態（登出完成、登出失敗、某個視窗登入），其他視窗跟著
const BADGE_CHANNEL = "megaweave-app-badge";
const CHANGED = "changed";
const SIGNING_OUT = "signing-out";
const SESSION = "session";
/** What public/sw.js posts to open windows after it set the badge from a Push */
const APP_BADGE_SET = "app-badge-set";
let badgeChannel: BroadcastChannel | null | undefined;

function otherWindows(): BroadcastChannel | null {
  if (badgeChannel !== undefined) return badgeChannel;
  if (typeof BroadcastChannel === "undefined") return (badgeChannel = null);
  const channel = new BroadcastChannel(BADGE_CHANNEL);
  // Never keeps a test process (or a worker) alive by itself
  (channel as BroadcastChannel & { unref?: () => void }).unref?.();
  return (badgeChannel = channel);
}

type BadgeMessage =
  | { type: typeof CHANGED }
  | { type: typeof SIGNING_OUT }
  | { type: typeof SESSION; signedIn: boolean };

function tellOtherWindows(message: BadgeMessage): void {
  otherWindows()?.postMessage(message);
}

function messageData(event: MessageEvent): {
  type?: unknown;
  signedIn?: unknown;
} {
  const data: unknown = event.data;
  return data && typeof data === "object" ? data : {};
}

// Signed in: the server's count. Signed out: cleared, and it stays so. Either way a
// logout in progress is over (it finished, or failed and is still signed in)
function applySession(signedIn: boolean): void {
  signedOut = !signedIn;
  loggingOut = false;
  syncs += 1;
  if (signedIn) void syncAppBadge();
  else void applyAppBadge(0);
}

/**
 * The session as the server confirmed it (Navbar's currentUser, a logout's outcome).
 * Every open window shares it, so they all follow. Never throws.
 */
export function followSession(signedIn: boolean): void {
  tellOtherWindows({ type: SESSION, signedIn });
  applySession(signedIn);
}

function startLogout(): void {
  loggingOut = true;
  syncs += 1;
  void applyAppBadge(0);
}

/**
 * A change from elsewhere (a Push, another window) while this window thinks it is
 * signed out: another window may have signed in since, so only the server's 401
 * clears the badge. Never throws.
 */
async function clearIfSignedOut(): Promise<void> {
  try {
    await api("/api/push/badge");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && signedOut) {
      await applyAppBadge(0);
    }
  }
}

/** After a logout that failed (still signed in): every window shows the count again. Never throws */
export function cancelLogout(): void {
  followSession(true);
}

/** Call once a request that marked Notifications or conversations read succeeded */
export function unreadChanged(): void {
  tellOtherWindows({ type: CHANGED });
  void syncAppBadge();
}

/**
 * Keeps the badge on the server's count while this window is open: syncs when the
 * window comes back into view, when another window read something (unreadChanged),
 * and after the service worker set the badge from a Push, whose count may be older
 * than a read here. The last two also call onChangedElsewhere, for the window to
 * reload its own unread counts. During a logout a Push's badge is cleared at once;
 * signed out, only once the server confirms. Follows the other windows' logouts and
 * sessions. Returns the stop.
 */
export function watchAppBadge(onChangedElsewhere: () => void): () => void {
  const changedElsewhere = () => {
    if (loggingOut) {
      void applyAppBadge(0);
    } else if (signedOut) {
      void clearIfSignedOut();
    } else {
      onChangedElsewhere();
      void syncAppBadge();
    }
  };
  const fromWindows = (event: MessageEvent) => {
    const message = messageData(event);
    if (message.type === CHANGED) changedElsewhere();
    else if (message.type === SIGNING_OUT) startLogout();
    else if (
      message.type === SESSION &&
      typeof message.signedIn === "boolean"
    ) {
      applySession(message.signedIn);
    }
  };
  const fromWorker = (event: MessageEvent) => {
    if (messageData(event).type === APP_BADGE_SET) changedElsewhere();
  };
  const backInView = () => {
    if (document.visibilityState === "visible") void syncAppBadge();
  };

  const channel = otherWindows();
  channel?.addEventListener("message", fromWindows);
  const worker = supportsServiceWorker() ? navigator.serviceWorker : null;
  const workerListens = typeof worker?.addEventListener === "function";
  if (workerListens) worker.addEventListener("message", fromWorker);
  const hasPage =
    typeof window !== "undefined" && typeof document !== "undefined";
  if (hasPage) {
    window.addEventListener("focus", backInView);
    document.addEventListener("visibilitychange", backInView);
  }
  return () => {
    channel?.removeEventListener("message", fromWindows);
    if (workerListens) worker.removeEventListener("message", fromWorker);
    if (hasPage) {
      window.removeEventListener("focus", backInView);
      document.removeEventListener("visibilitychange", backInView);
    }
  };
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

//* 這台裝置的推播（Push）狀態：只看瀏覽器能力，不碰任何 API；Settings 依它決定顯示什麼
export type PushState =
  | "unconfigured"
  | "unsupported"
  | "needs-install"
  | "denied"
  | "available"
  | "enabled";

export interface PushCapabilities {
  /** The server has VAPID keys (GET /api/push/public-key returned one) */
  configured: boolean;
  serviceWorker: boolean;
  pushManager: boolean;
  notification: boolean;
  /** Notification.permission; null without the Notification API */
  permission: NotificationPermission | null;
  ios: boolean;
  /** Running as an installed home-screen app */
  standalone: boolean;
  /** This browser has a push subscription */
  subscribed: boolean;
}

export function pushState(c: PushCapabilities): PushState {
  //* server 沒設定 VAPID key：不是瀏覽器的問題，Settings 整段不顯示
  if (!c.configured) return "unconfigured";
  //* iOS 只有加到主畫面的 App 能推播（16.4+）；Safari 分頁連 PushManager 都沒有
  if (c.ios && !c.standalone) return "needs-install";
  if (!c.serviceWorker || !c.pushManager || !c.notification) {
    return "unsupported";
  }
  if (c.permission === "denied") return "denied";
  if (c.subscribed && c.permission === "granted") return "enabled";
  return "available";
}

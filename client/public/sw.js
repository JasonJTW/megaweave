// Push service worker (#321): shows each Push, sets the app icon badge from it (#327)
// and opens its page when tapped.
// Hand-written and deliberately thin: no fetch handler, no caching, no offline support.
// Every push must show a notification: iOS revokes the subscription of a site that
// receives a push without showing one.

const FALLBACK_TITLE = "MegaWeaving";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

/** A same-origin URL to open; anything else opens the home page */
function targetUrl(value) {
  try {
    const url = new URL(typeof value === "string" ? value : "/", self.location.origin);
    if (url.origin === self.location.origin) return url.href;
  } catch {
    // Fall through to the home page
  }
  return new URL("/", self.location.origin).href;
}

function readPayload(event) {
  try {
    const data = event.data ? event.data.json() : null;
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

/**
 * Sets the app icon badge to the Push's unread count (0 clears it). Does nothing where
 * the Badging API is missing or the count is not one; a failure never stops the Push.
 * Resolves true when it set the badge.
 */
async function setBadge(count) {
  const nav = self.navigator;
  if (!nav || typeof nav.setAppBadge !== "function") return false;
  if (!Number.isInteger(count) || count < 0) return false;
  try {
    if (count === 0 && typeof nav.clearAppBadge === "function") {
      await nav.clearAppBadge();
    } else {
      await nav.setAppBadge(count);
    }
    return true;
  } catch {
    // The badge is a hint; the notification is what matters
    return false;
  }
}

/**
 * The Push's count was taken when it was sent: one that arrives after the user read
 * something in an open window is stale. Open windows then fetch the current count
 * from the server (lib/push.ts watchAppBadge).
 */
async function tellWindowsBadgeSet() {
  try {
    const windows = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });
    for (const client of windows) client.postMessage({ type: "app-badge-set" });
  } catch {
    // The badge is a hint
  }
}

async function updateBadge(count) {
  if (await setBadge(count)) await tellWindowsBadgeSet();
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event);
  const title =
    typeof payload.title === "string" && payload.title ? payload.title : FALLBACK_TITLE;
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body: typeof payload.body === "string" ? payload.body : "",
        icon: "/favicon-192x192.png",
        data: { url: targetUrl(payload.url) },
      }),
      updateBadge(payload.badge),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = targetUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of windows) {
        try {
          const navigated = await client.navigate(url);
          await (navigated || client).focus();
          return;
        } catch {
          // Not navigable (e.g. not controlled yet): try the next window, then open one
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

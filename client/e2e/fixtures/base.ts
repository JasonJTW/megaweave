import {
  test as base,
  expect,
  type BrowserContext,
  type Locator,
} from "@playwright/test";

/**
 * Third-party requests E2E must never make: ads and analytics add noise and
 * flakiness, Google Maps bills per load, and Sentry would receive test errors.
 */
const BLOCKED_HOSTS = [
  "pagead2.googlesyndication.com",
  "googleads.g.doubleclick.net",
  "www.googletagmanager.com",
  "www.google-analytics.com",
  "maps.googleapis.com",
  "connect.facebook.net",
];

// The local stack must never reach production; remote runs target it on purpose
const blockProduction = !process.env.E2E_BASE_URL;

function isBlocked(url: URL): boolean {
  const { hostname } = url;
  return (
    BLOCKED_HOSTS.includes(hostname) ||
    hostname.endsWith(".sentry.io") ||
    hostname === "plausible.io" ||
    (blockProduction &&
      (hostname === "megaweaving.net" || hostname.endsWith(".megaweaving.net")))
  );
}

/** Where the client remembers the one-time Push invitation (lib/pushInvitation.ts) */
export const PUSH_INVITATION_KEY = "megaweave_push_invitation";

/** Blocks third parties and skips first-visit overlays; for a context a spec launches itself */
export async function prepareContext(context: BrowserContext): Promise<void> {
  await context.route(
    (url) => isBlocked(url),
    (route) => route.abort("blockedbyclient"),
  );
  await context.addInitScript((pushInvitationKey) => {
    window.localStorage.setItem("megaweave_tour_seen", "true");
    // The Push invitation would cover the page after a spec's first message or weave
    // request; e2e/chatPopup.spec.ts starts without this
    if (!window.localStorage.getItem(pushInvitationKey)) {
      window.localStorage.setItem(
        pushInvitationKey,
        JSON.stringify({ dismissed: true, passed: [] }),
      );
    }
  }, PUSH_INVITATION_KEY);
}

/**
 * Starts the context without the Push invitation dismissed (prepareContext dismisses
 * it), once per tab, so a reload keeps what the page stored since. Call after
 * prepareContext.
 */
export async function offerPushInvitation(
  context: BrowserContext,
): Promise<void> {
  await context.addInitScript((key) => {
    if (sessionStorage.getItem("e2e-push-invitation")) return;
    sessionStorage.setItem("e2e-push-invitation", "1");
    localStorage.setItem(key, JSON.stringify({ dismissed: false, passed: [] }));
  }, PUSH_INVITATION_KEY);
}

/**
 * A touch screen has no hover, so the control has to show without one. `toBeVisible`
 * alone accepts opacity 0.
 */
export async function expectShownWithoutHover(control: Locator): Promise<void> {
  await expect(control).toBeVisible();
  await expect(control).toHaveCSS("opacity", "1");
}

/** `test` for every spec: blocks third parties and skips first-visit overlays. */
export const test = base.extend({
  context: async ({ context }, provide) => {
    await prepareContext(context);
    await provide(context);
  },
});

export { expect };

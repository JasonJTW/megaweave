import type { BrowserContext, CDPSession, Page } from "@playwright/test";
import { test, expect, prepareContext } from "./fixtures/base";
import { API_URL, hasTestUser, testUser } from "./fixtures/auth";

// Push (#323) on Chromium only: WebKit has no CDP to deliver a push with.
// The headless shell Playwright uses by default has no notifications, and Chromium
// turns Push off in incognito contexts, so this spec launches the full Chromium
// (channel "chromium") with a regular profile.
// Subscribing goes through Google's push service, which hangs at random under test
// load, so the page gets a stand-in PushManager subscription (stubPushManager); the
// push itself still reaches the real service worker through CDP.

const SWITCH_NAME = "在這台裝置接收推播";

function isPushDevices(method: string) {
  return (response: { url(): string; request(): { method(): string } }) =>
    new URL(response.url()).pathname === "/api/push/devices" &&
    response.request().method() === method;
}

/** Replaces PushManager subscribe/getSubscription with an in-page fake subscription */
function stubPushManager() {
  let current: PushSubscription | null = null;
  let count = 0;
  const bytes = (n: number) =>
    btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n))))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  PushManager.prototype.subscribe = async function () {
    count += 1;
    const json = {
      endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${count}-${bytes(8)}`,
      expirationTime: null,
      keys: { p256dh: bytes(65), auth: bytes(16) },
    };
    const subscription = {
      endpoint: json.endpoint,
      toJSON: () => json,
      unsubscribe: async () => {
        if (current === subscription) current = null;
        return true;
      },
    } as unknown as PushSubscription;
    current = subscription;
    return subscription;
  };
  PushManager.prototype.getSubscription = async () => current;
}

async function serviceWorkerRegistrationId(cdp: CDPSession): Promise<string> {
  const registration = new Promise<string>((resolve) => {
    cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const active = registrations.find(
        (r: { isDeleted: boolean; scopeURL: string }) =>
          !r.isDeleted && new URL(r.scopeURL).pathname === "/",
      );
      if (active) resolve(active.registrationId);
    });
  });
  await cdp.send("ServiceWorker.enable");
  return registration;
}

function shownNotifications(page: Page) {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (await registration.getNotifications()).map(({ title, body }) => ({
      title,
      body,
    }));
  });
}

async function turnOn(page: Page): Promise<string> {
  const pushSwitch = page.getByRole("switch", { name: SWITCH_NAME });
  await expect(pushSwitch).toHaveAttribute("aria-checked", "false");
  const stored = page.waitForResponse(isPushDevices("PUT"));
  await pushSwitch.click();
  const response = await stored;
  // The real API responds only after storing the Push Device
  expect(response.ok(), await response.text()).toBeTruthy();
  const { endpoint, keys } = response.request().postDataJSON();
  expect(endpoint).toMatch(/^https:\/\//);
  expect(keys).toEqual({
    p256dh: expect.any(String),
    auth: expect.any(String),
  });
  await expect(pushSwitch).toHaveAttribute("aria-checked", "true");
  return endpoint;
}

test("Push: turn on in Settings, show a delivered push, turn off, and release on logout", async ({
  browserName,
  playwright,
  baseURL,
}, testInfo) => {
  test.skip(browserName !== "chromium", "Push is tested on Chromium only");
  test.skip(!hasTestUser, "E2E_USER_EMAIL / E2E_USER_PASSWORD not set");
  // Launches a second, full Chromium: under the full suite's load that can outlast
  // the default 30 s timeout
  test.slow();
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } =
    testInfo.project.use;

  let context: BrowserContext | undefined;
  try {
    context = await playwright.chromium.launchPersistentContext(
      testInfo.outputPath("profile"),
      {
        channel: "chromium",
        // ignoreHTTPSErrors covers page requests only: registering a service worker
        // still needs a trusted certificate, and CI serves a self-signed one
        args: ["--ignore-certificate-errors"],
        baseURL,
        ignoreHTTPSErrors: true,
        locale: "zh-TW",
        extraHTTPHeaders: { "Accept-Language": "zh-TW,zh;q=0.9" },
        reducedMotion: "reduce",
        viewport,
        userAgent,
        deviceScaleFactor,
        isMobile,
        hasTouch,
        // playwright.config.ts blocks service workers for every other spec
        serviceWorkers: "allow",
      },
    );
    await prepareContext(context);
    await context.addInitScript(stubPushManager);
    await context.grantPermissions(["notifications"], { origin: baseURL });
    // A session of its own: logging out below must not end the session other specs share
    const signIn = await context.request.post(`${API_URL}/api/signin`, {
      data: { email: testUser.email, password: testUser.password },
    });
    expect(signIn.ok(), await signIn.text()).toBeTruthy();

    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto("/settings");
    await expect(
      page.getByRole("heading", { name: "推播", level: 2 }),
    ).toBeVisible();
    const endpoint = await turnOn(page);

    // A push straight to the service worker, as a push service would deliver it
    const cdp = await context.newCDPSession(page);
    const registrationId = await serviceWorkerRegistrationId(cdp);
    const push = {
      title: "新的交織請求",
      body: "E2E 對「舊椅子」送出交織請求",
      url: "/notifications",
    };
    await cdp.send("ServiceWorker.deliverPushMessage", {
      origin: new URL(baseURL!).origin,
      registrationId,
      data: JSON.stringify(push),
    });
    await expect
      .poll(() => shownNotifications(page))
      .toEqual([{ title: push.title, body: push.body }]);

    // Turning Push off removes this device
    const pushSwitch = page.getByRole("switch", { name: SWITCH_NAME });
    const removed = page.waitForResponse(isPushDevices("DELETE"));
    await pushSwitch.click();
    const removal = await removed;
    expect(removal.ok(), await removal.text()).toBeTruthy();
    expect(removal.request().postDataJSON()).toEqual({ endpoint });
    await expect(pushSwitch).toHaveAttribute("aria-checked", "false");

    // Logging out removes this device too
    const second = await turnOn(page);
    const released = page.waitForResponse(isPushDevices("DELETE"));
    await page.getByRole("button", { name: "開啟主選單" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /^登出/ })
      .click();
    const release = await released;
    expect(release.ok(), await release.text()).toBeTruthy();
    expect(release.request().postDataJSON()).toEqual({ endpoint: second });
    await expect(page).toHaveURL((url) => url.pathname === "/");
  } finally {
    await context?.close();
  }
});

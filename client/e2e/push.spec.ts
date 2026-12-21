import { randomUUID } from "crypto";
import type { BrowserContext, CDPSession, Page } from "@playwright/test";
import { request as playwrightRequest } from "@playwright/test";
import {
  test,
  expect,
  offerPushInvitation,
  prepareContext,
} from "./fixtures/base";
import { API_URL, hasTestUser, testUser } from "./fixtures/auth";
import zhTW from "../messages/zh-TW.json";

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

/**
 * Replaces PushManager subscribe/getSubscription with a fake subscription, kept in
 * sessionStorage so it survives a full navigation in the tab
 */
function stubPushManager() {
  const KEY = "e2e-push-subscription";
  let current: PushSubscription | null = null;
  let count = 0;
  const fake = (json: {
    endpoint: string;
    expirationTime: null;
    keys: { p256dh: string; auth: string };
  }) => {
    const subscription = {
      endpoint: json.endpoint,
      toJSON: () => json,
      unsubscribe: async () => {
        if (current === subscription) {
          current = null;
          sessionStorage.removeItem(KEY);
        }
        return true;
      },
    } as unknown as PushSubscription;
    return subscription;
  };
  const stored = sessionStorage.getItem(KEY);
  if (stored) current = fake(JSON.parse(stored));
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
    const subscription = fake(json);
    current = subscription;
    sessionStorage.setItem(KEY, JSON.stringify(json));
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

/** The Push Device the PUT stored; the real API responds only after storing it */
async function storedEndpoint(
  response: Awaited<ReturnType<Page["waitForResponse"]>>,
): Promise<string> {
  expect(response.ok(), await response.text()).toBeTruthy();
  const { endpoint, keys } = response.request().postDataJSON();
  expect(endpoint).toMatch(/^https:\/\//);
  expect(keys).toEqual({
    p256dh: expect.any(String),
    auth: expect.any(String),
  });
  return endpoint;
}

async function turnOn(page: Page): Promise<string> {
  const pushSwitch = page.getByRole("switch", { name: SWITCH_NAME });
  await expect(pushSwitch).toHaveAttribute("aria-checked", "false");
  const stored = page.waitForResponse(isPushDevices("PUT"));
  await pushSwitch.click();
  const endpoint = await storedEndpoint(await stored);
  await expect(pushSwitch).toHaveAttribute("aria-checked", "true");
  return endpoint;
}

/** A post by a freshly signed-up author, so the test user can message about it */
async function postByAnotherUser(): Promise<string> {
  const unique = randomUUID().slice(0, 8);
  const username = `e2e-push-author-${unique}`;
  const author = await playwrightRequest.newContext({
    ignoreHTTPSErrors: true,
  });
  try {
    const signup = await author.post(`${API_URL}/api/signup`, {
      data: {
        username,
        email: `${username}@megaweave.test`,
        password: "e2e-password-123",
      },
    });
    expect(signup.ok(), await signup.text()).toBeTruthy();
    const res = await author.post(`${API_URL}/api/posts`, {
      data: {
        title: `E2E Push ${unique}`,
        content: "Created by Playwright",
        type: "share",
        categoryId: 1,
        conditionLevel: 2,
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        // Parallel workers inserting the same place_id race on the locations table
        place_id: `e2e-taipei-101-${unique}`,
        location_name: "Taipei 101",
        full_address: "台北市信義區信義路五段7號",
        city: "台北市",
        lat: 25.0339,
        lng: 121.5645,
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    return (await res.json()).post.public_id;
  } finally {
    await author.dispose();
  }
}

test("Push: turn on from the invitation, show a delivered push, turn off in Settings, and release on logout", async ({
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
    await offerPushInvitation(context);
    await context.addInitScript(stubPushManager);
    await context.grantPermissions(["notifications"], { origin: baseURL });
    // A session of its own: logging out below must not end the session other specs share
    const signIn = await context.request.post(`${API_URL}/api/signin`, {
      data: { email: testUser.email, password: testUser.password },
    });
    expect(signIn.ok(), await signIn.text()).toBeTruthy();

    const page = context.pages()[0] ?? (await context.newPage());

    // The first private message invites to turn Push on, from the tap
    const publicId = await postByAnotherUser();
    // Clicking before the session is loaded redirects to /signin
    const currentUser = page.waitForResponse(
      (res) => res.url().endsWith("/api/currentUser") && res.ok(),
    );
    await page.goto(`/item/${publicId}`, { timeout: 30_000 });
    await currentUser;
    await page
      .getByRole("button", { name: zhTW.Comments.messageAboutItem })
      .filter({ visible: true })
      .first()
      .click();
    const composer = page.locator("form").filter({
      has: page.getByPlaceholder(zhTW.Chat.popupPlaceholder),
    });
    await composer
      .getByPlaceholder(zhTW.Chat.popupPlaceholder)
      .fill("Is it still available?");
    const sent = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/messages" &&
        res.request().method() === "POST",
    );
    await composer.locator('button[type="submit"]').click();
    expect((await sent).status()).toBe(201);
    const invitation = page.getByRole("complementary", {
      name: zhTW.PushInvitation.title,
    });
    const stored = page.waitForResponse(isPushDevices("PUT"));
    await invitation
      .getByRole("button", { name: zhTW.PushInvitation.enable })
      .click({ timeout: 15_000 });
    const endpoint = await storedEndpoint(await stored);
    await expect(invitation).toBeHidden();
    // The chat popup survives navigation and would cover the Settings switches
    await page.getByRole("button", { name: zhTW.Chat.close }).click();
    await expect(
      page.getByRole("button", { name: zhTW.Chat.close }),
    ).toBeHidden();

    await page.goto("/settings");
    await expect(
      page.getByRole("heading", { name: "推播", level: 2 }),
    ).toBeVisible();
    await expect(
      page.getByRole("switch", { name: SWITCH_NAME }),
    ).toHaveAttribute("aria-checked", "true");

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

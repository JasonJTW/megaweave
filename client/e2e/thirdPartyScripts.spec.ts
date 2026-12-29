import type { Page } from "@playwright/test";
import { API_URL } from "./fixtures/auth";
import { test, expect } from "./fixtures/base";
import zhTW from "../messages/zh-TW.json";

const FACEBOOK_SDK = "https://connect.facebook.net/en_US/sdk.js";

/** Opens the page and returns the hosts it requested or added a script from. */
async function hostsLoadedBy(page: Page, path: string): Promise<string[]> {
  const urls: string[] = [];
  // The fixture aborts third-party requests, but they still count
  page.on("request", (req) => urls.push(req.url()));
  await page.goto(path);
  // Google Maps is the layout's last script, so once its tag is in the page the scripts
  // before it have run. Its request alone proves nothing: the HTML preloads it before
  // any script runs.
  await expect(
    page.locator('script[src^="https://maps.googleapis.com/"]'),
  ).toBeAttached();
  // A script added a moment ago may not have reported its request yet; its tag is there
  urls.push(
    ...(await page
      .locator("script[src]")
      .evaluateAll((scripts) =>
        scripts.map((script) => (script as HTMLScriptElement).src),
      )),
  );
  return urls.map((url) => new URL(url).hostname);
}

function expectNoAdsOrFacebook(hosts: string[]) {
  expect(
    hosts.filter((host) =>
      /(^|\.)(googlesyndication\.com|connect\.facebook\.net)$/.test(host),
    ),
  ).toEqual([]);
}

test.describe("third-party scripts", { tag: "@one-browser" }, () => {
  test("the home page loads neither AdSense nor the Facebook SDK", async ({
    page,
  }) => {
    expectNoAdsOrFacebook(await hostsLoadedBy(page, "/"));
  });

  test("an item page loads neither AdSense nor the Facebook SDK", async ({
    page,
    request,
  }) => {
    const feed = await request.get(`${API_URL}/api/posts/feed?limit=1`);
    expect(feed.ok(), await feed.text()).toBeTruthy();
    const { posts } = (await feed.json()) as { posts: { public_id: string }[] };

    expectNoAdsOrFacebook(
      await hostsLoadedBy(page, `/item/${posts[0].public_id}`),
    );
  });

  for (const { path, button } of [
    { path: "/signin", button: zhTW.Auth.logInWithFacebook },
    { path: "/signup", button: "Facebook" },
  ]) {
    test(`${path} loads the Facebook SDK and enables its button`, async ({
      page,
    }) => {
      // Stands in for the real SDK, which calls fbAsyncInit once it has defined FB
      await page.route(FACEBOOK_SDK, (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: `
            window.FB = {
              init: (options) => { window.fbInitOptions = options; },
              AppEvents: { logPageView: () => {} },
            };
            window.fbAsyncInit();
          `,
        }),
      );
      await page.goto(path);

      await expect(
        page.getByRole("button", { name: button, exact: true }),
      ).toBeEnabled();
      expect(
        await page.evaluate(() => ({
          defined: Boolean(window.FB),
          options: (window as unknown as { fbInitOptions?: unknown })
            .fbInitOptions,
        })),
      ).toMatchObject({
        defined: true,
        options: { appId: expect.stringMatching(/.+/), cookie: true },
      });
    });
  }
});

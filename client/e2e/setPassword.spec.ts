import { readFile } from "fs/promises";
import type { Page } from "@playwright/test";
import { test as guestTest } from "./fixtures/base";
import { API_URL, AUTH_FILE, hasTestUser, test, expect } from "./fixtures/auth";
import zhTW from "../messages/zh-TW.json";
import en from "../messages/en.json";

// Setting a password after a Google or Facebook sign-in (#392): the way to Settings and the
// section there. E2E can't sign in with a provider, so the provider's answer, the session's
// provider and the save are stubbed; the server's side is accountTakeover.db.test.ts.

const copy = zhTW.Settings.password;
const heading = (page: Page) =>
  page.getByRole("heading", { name: copy.title, exact: true });

async function signedInWith(page: Page, provider: string) {
  await page.route("**/api/currentUser", async (route) => {
    const response = await route.fetch();
    // Nobody is signed in yet on the sign-in pages
    if (!response.ok()) return route.fulfill({ response });
    const { user } = await response.json();
    await route.fulfill({ response, json: { user: { ...user, provider } } });
  });
}

test("a user whose old password was removed can set a new one", async ({
  page,
}) => {
  await signedInWith(page, "google");
  const bodies: unknown[] = [];
  await page.route("**/api/me/password", async (route) => {
    bodies.push(route.request().postDataJSON());
    // The first try comes too late after the sign-in
    await (bodies.length === 1
      ? route.fulfill({
          status: 403,
          json: { code: "PROVIDER_SIGNIN_REQUIRED", errorMessage: "" },
        })
      : route.fulfill({ json: { message: "Password saved" } }));
  });

  await page.goto("/settings?passwordRemoved=1");
  const notice = page.getByText(copy.removed.replace("{provider}", "Google"));
  await expect(notice).toBeVisible();
  await page.getByLabel(copy.label).fill("new-password-1");
  await page.getByRole("button", { name: copy.save }).click();
  await expect(
    page.getByText(zhTW.Errors.PROVIDER_SIGNIN_REQUIRED),
  ).toBeVisible();
  await expect(page.getByLabel(copy.label)).toHaveValue("new-password-1");

  await page.getByRole("button", { name: copy.save }).click();
  await expect(page.getByText(copy.saved)).toBeVisible();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(heading(page)).toBeVisible();
  await expect(notice).toHaveCount(0);
  // For the account on the page, which the server compares with the one signed in
  const { user } = await (
    await page.request.get(`${API_URL}/api/currentUser`)
  ).json();
  const body = { password: "new-password-1", public_id: user.public_id };
  expect(bodies).toEqual([body, body]);
});

test("is not offered in a session opened with a password", async ({ page }) => {
  await signedInWith(page, "native");
  await page.goto("/settings");
  await expect(
    page.getByRole("heading", { name: zhTW.Settings.language }),
  ).toBeVisible();
  await expect(heading(page)).toHaveCount(0);
});

for (const { locale, prefix, messages } of [
  { locale: "zh-TW", prefix: "", messages: zhTW },
  { locale: "en", prefix: "/en", messages: en },
]) {
  for (const { path, button } of [
    { path: "/signin", button: messages.Auth.logInWithFacebook },
    { path: "/signup", button: "Facebook" },
  ]) {
    guestTest(
      `a Facebook sign-in on ${path} that removed the old password leads to Settings (${locale})`,
      async ({ context, page }) => {
        guestTest.skip(!hasTestUser, "E2E_USER_EMAIL not set");
        // Stands in for Facebook's SDK, which fixtures/base.ts blocks
        await page.addInitScript(() => {
          const login = (done: (response: object) => void) =>
            done({
              status: "connected",
              authResponse: { accessToken: "facebook-token" },
            });
          Object.assign(window, { FB: { login } });
        });
        await signedInWith(page, "facebook");
        const bodies: unknown[] = [];
        await page.route("**/api/signin/facebook", async (route) => {
          bodies.push(route.request().postDataJSON());
          // auth.setup.ts's session: signing in again would count against the rate limit
          const { cookies } = JSON.parse(await readFile(AUTH_FILE, "utf8"));
          await context.addCookies(cookies);
          await route.fulfill({
            json: { message: "Sign in successful", passwordRemoved: true },
          });
        });

        await page.goto(`${prefix}${path}`);
        await page.getByRole("button", { name: button, exact: true }).click();

        await expect(page).toHaveURL(
          (url) =>
            url.pathname + url.search ===
            `${prefix}/settings?passwordRemoved=1`,
        );
        await expect(
          page.getByText(
            messages.Settings.password.removed.replace(
              "{provider}",
              "Facebook",
            ),
          ),
        ).toBeVisible();
        expect(bodies).toEqual([{ accessToken: "facebook-token" }]);
      },
    );
  }
}

import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/auth";
import zhTW from "../messages/zh-TW.json";

// The Settings section that sets a password after a Google or Facebook sign-in (#392). E2E
// can't sign in with a provider, so the session's provider and the save are stubbed; the
// server's side is accountTakeover.db.test.ts.

const copy = zhTW.Settings.password;
const heading = (page: Page) =>
  page.getByRole("heading", { name: copy.title, exact: true });

async function signedInWith(page: Page, provider: string) {
  await page.route("**/api/currentUser", async (route) => {
    const response = await route.fetch();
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
  expect(bodies).toEqual([
    { password: "new-password-1" },
    { password: "new-password-1" },
  ]);
});

test("is not offered in a session opened with a password", async ({ page }) => {
  await signedInWith(page, "native");
  await page.goto("/settings");
  await expect(
    page.getByRole("heading", { name: zhTW.Settings.language }),
  ).toBeVisible();
  await expect(heading(page)).toHaveCount(0);
});

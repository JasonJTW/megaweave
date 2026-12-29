import type { Page } from "@playwright/test";
import { API_URL, expect } from "./fixtures/auth";
import { test } from "./fixtures/base";
import {
  emailedPath,
  signUpUnverified,
  type Account,
} from "./fixtures/accounts";
import zhTW from "../messages/zh-TW.json";
import en from "../messages/en.json";

// A forgotten password (ADR 0018): from the sign-in page to the emailed link, a new password
// and back. What the link does to the account: passwordResetRoute.db.test.ts.

const NEW_PASSWORD = "e2e-new-password-1";
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });

async function askForLink(page: Page, email: string, copy = zhTW) {
  await page.getByLabel(copy.Auth.email).fill(email);
  await page.getByRole("button", { name: copy.ResetPassword.send }).click();
  await expect(heading(page, copy.ResetPassword.sentTitle)).toBeVisible();
}

async function signInWith(page: Page, { email }: Account, password: string) {
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.locator('form button[type="submit"]').click();
}

test("a forgotten password is replaced with the emailed link, once", async ({
  page,
  context,
}) => {
  const account = await signUpUnverified("e2e-reset");
  try {
    await page.goto("/signin");
    await page.getByRole("link", { name: zhTW.Auth.forgotPassword }).click();
    await expect(heading(page, zhTW.ResetPassword.forgotTitle)).toBeVisible();
    await askForLink(page, account.email);
    const link = await emailedPath(account.email, "reset-password");
    expect(link).toMatch(/^\/reset-password#token=[0-9a-f]{64}$/);

    // The browser that opens it is signed in, on a session the reset ends
    const { cookies } = await account.api.storageState();
    await context.addCookies(cookies);
    await page.goto(link);
    await expect(heading(page, zhTW.ResetPassword.newTitle)).toBeVisible();
    // The token is not left where Sentry or a screenshot would pick it up
    await expect(page).toHaveURL(
      (url) => url.pathname === "/reset-password" && url.hash === "",
    );
    await page.getByLabel(zhTW.Settings.password.label).fill(NEW_PASSWORD);
    await page
      .getByRole("button", { name: zhTW.Settings.password.save })
      .click();
    await expect(heading(page, zhTW.ResetPassword.savedTitle)).toBeVisible();
    const session = await account.api.get(`${API_URL}/api/currentUser`);
    expect(session.status()).toBe(401);

    await page
      .getByRole("main")
      .getByRole("link", { name: zhTW.ResetPassword.signIn })
      .click();
    await expect(page).toHaveURL((url) => url.pathname === "/signin");
    await signInWith(page, account, NEW_PASSWORD);
    await expect(page).toHaveURL((url) => url.pathname === "/");

    // Used up, and it opens for someone who is signed in
    await page.goto(link);
    await page.getByLabel(zhTW.Settings.password.label).fill("another-one-1");
    await page
      .getByRole("button", { name: zhTW.Settings.password.save })
      .click();
    await expect(heading(page, zhTW.ResetPassword.invalidTitle)).toBeVisible();
    // A newer link in the same tab changes only the fragment
    await page.evaluate(() => {
      window.location.hash = `#token=${"0".repeat(64)}`;
    });
    await expect(heading(page, zhTW.ResetPassword.newTitle)).toBeVisible();
    await expect(page).toHaveURL((url) => url.hash === "");
  } finally {
    await account.api.dispose();
  }
});

test("in English, and the same for an address without an account", async ({
  page,
}) => {
  await page.goto("/en/reset-password");
  await expect(heading(page, en.ResetPassword.invalidTitle)).toBeVisible();
  await page.getByRole("link", { name: en.ResetPassword.askAgain }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/en/forgot-password");
  await askForLink(page, "nobody@megaweave.test", en);
  await expect(page.getByText(/^If nobody@megaweave.test has/)).toBeVisible();
});

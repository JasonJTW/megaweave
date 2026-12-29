import type { Browser, Page } from "@playwright/test";
import { API_URL, expect, test } from "./fixtures/auth";
import { prepareContext, test as base } from "./fixtures/base";
import {
  emailedPath,
  signUpUnverified,
  type Account,
} from "./fixtures/accounts";
import zhTW from "../messages/zh-TW.json";
import en from "../messages/en.json";

// Proving the login email after sign-up (ADR 0017): the banner, the emailed link and the page
// it opens. What the server refuses until then: emailVerificationRoute.db.test.ts.

const banner = (page: Page, copy = zhTW.VerifyEmail) =>
  page.getByRole("complementary", { name: copy.label, exact: true });

async function pageOf(browser: Browser, account?: Account): Promise<Page> {
  const context = await browser.newContext({
    storageState: await account?.api.storageState(),
    ignoreHTTPSErrors: true,
    locale: "zh-TW",
    extraHTTPHeaders: { "Accept-Language": "zh-TW,zh;q=0.9" },
  });
  await prepareContext(context);
  return context.newPage();
}

base(
  "a new account verifies its email with the link it was sent",
  async ({ browser }) => {
    const account = await signUpUnverified("e2e-verify");
    const page = await pageOf(browser, account);
    try {
      const first = await emailedPath(account.email, "verify-email");
      const post = () => account.api.post(`${API_URL}/api/posts`, { data: {} });
      expect((await (await post()).json()).code).toBe("EMAIL_NOT_VERIFIED");
      await page.goto("/en");
      await expect(banner(page, en.VerifyEmail)).toContainText(account.email);
      await page.goto("/");
      await expect(banner(page)).toContainText(account.email);
      await banner(page)
        .getByRole("button", { name: zhTW.VerifyEmail.sendAgain })
        .click();
      await expect(
        page.getByText(zhTW.VerifyEmail.sent.replace("{email}", account.email)),
      ).toBeVisible();

      const link = await emailedPath(account.email, "verify-email", 2);
      expect(link).not.toBe(first);
      // Whoever only has the email is asked to sign in, and comes back to the link
      const guest = await pageOf(browser);
      await guest.goto(link);
      await expect(guest).toHaveURL(
        (url) =>
          url.pathname === "/signin" &&
          url.searchParams.get("returnTo") === link,
      );
      await guest.context().close();

      const linkTab = await page.context().newPage();
      await linkTab.goto(link);
      await expect(
        linkTab.getByRole("heading", { name: zhTW.VerifyEmail.verifiedTitle }),
      ).toBeVisible();
      await expect(banner(linkTab)).toHaveCount(0);
      // Back in the first tab. Headless tabs all count as focused, so the event is sent by hand
      await expect(banner(page)).toBeVisible();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(banner(page)).toHaveCount(0);
      expect((await (await post()).json()).code).not.toBe("EMAIL_NOT_VERIFIED");
    } finally {
      await page.context().close();
      await account.api.dispose();
    }
  },
);

base(
  "a link opened after the session ended leads to sign-in and back",
  async ({ browser }) => {
    const account = await signUpUnverified("e2e-verify-expired");
    const page = await pageOf(browser, account);
    try {
      const link = await emailedPath(account.email, "verify-email");
      // Ends the session; the page's own cookies stay
      await account.api.post(`${API_URL}/api/signout`);

      await page.goto(link);

      await expect(page).toHaveURL(
        (url) =>
          url.pathname === "/signin" &&
          url.searchParams.get("returnTo") === link,
      );
      await page.locator("#email").fill(account.email);
      await page.locator("#password").fill(account.password);
      await page.locator('form button[type="submit"]').click();
      await expect(
        page.getByRole("heading", { name: zhTW.VerifyEmail.verifiedTitle }),
      ).toBeVisible();
    } finally {
      await page.context().close();
      await account.api.dispose();
    }
  },
);

base(
  "a link for another account changes nothing and says so",
  async ({ browser }) => {
    const account = await signUpUnverified("e2e-verify-other");
    const page = await pageOf(browser, account);
    try {
      await page.goto(`/verify-email?token=${"0".repeat(64)}`);
      await expect(
        page.getByText(zhTW.Errors.EMAIL_LINK_INVALID),
      ).toBeVisible();
      await expect(banner(page)).toBeVisible();
    } finally {
      await page.context().close();
      await account.api.dispose();
    }
  },
);

test("an account from before the rule can put the reminder off, and verify later", async ({
  page,
}) => {
  await page.route("**/api/currentUser", async (route) => {
    const response = await route.fetch();
    const { user } = await response.json();
    await route.fulfill({
      response,
      json: { user: { ...user, email_status: "unverified" } },
    });
  });
  await page.goto("/settings");
  await banner(page)
    .getByRole("button", { name: zhTW.VerifyEmail.later })
    .click();
  await expect(banner(page)).toHaveCount(0);

  await page.reload();
  // Settings keeps the way to a link
  let requested = 0;
  await page.route("**/api/me/email-verification", async (route) => {
    requested += 1;
    await route.fulfill({ status: 202, json: { sent: true } });
  });
  await page
    .getByRole("region", { name: zhTW.VerifyEmail.label })
    .getByRole("button", { name: zhTW.VerifyEmail.send })
    .click();
  await expect(page.getByText(/^驗證信已寄到/)).toBeVisible();
  expect(requested).toBe(1);
  await expect(banner(page)).toHaveCount(0);
});

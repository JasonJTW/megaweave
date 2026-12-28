import type { Browser, Page } from "@playwright/test";
import { API_URL, expect, test } from "./fixtures/auth";
import { prepareContext, test as base } from "./fixtures/base";
import {
  signUpUnverified,
  verificationPath,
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

      const link = await verificationPath(account.email);
      // Whoever only has the email is asked to sign in, and comes back to the link
      const guest = await pageOf(browser);
      await guest.goto(link);
      await expect(guest).toHaveURL(
        (url) =>
          url.pathname === "/signin" &&
          url.searchParams.get("returnTo") === link,
      );
      await guest.context().close();

      await page.goto(link);
      await expect(
        page.getByRole("heading", { name: zhTW.VerifyEmail.verifiedTitle }),
      ).toBeVisible();
      await expect(banner(page)).toHaveCount(0);
      expect((await (await post()).json()).code).not.toBe("EMAIL_NOT_VERIFIED");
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

test("an account from before the rule can put the reminder off", async ({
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
  await expect(
    page.getByRole("heading", { name: zhTW.Settings.language }),
  ).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
});

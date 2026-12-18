import { test as guestTest } from "./fixtures/base";
import { test, expect } from "./fixtures/auth";

const LOCALES = [
  {
    locale: "zh-TW",
    prefix: "",
    title: "設定",
    menu: "開啟主選單",
    accountMenu: "帳號選單",
    profile: "個人檔案",
    otherLanguage: "English",
    note: "通知、Email 與推播會使用您選擇的語言。",
    nextLocale: "en",
    nextPrefix: "/en",
    nextTitle: "Settings",
  },
  {
    locale: "en",
    prefix: "/en",
    title: "Settings",
    menu: "Open menu",
    accountMenu: "Account menu",
    profile: "Profile",
    otherLanguage: "繁體中文",
    note: "Notifications, emails and Pushes use your selected language.",
    nextLocale: "zh-TW",
    nextPrefix: "",
    nextTitle: "設定",
  },
] as const;

for (const copy of LOCALES) {
  guestTest(`Settings requires sign-in in ${copy.locale}`, async ({ page }) => {
    await page.goto(`${copy.prefix}/settings`);
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `${copy.prefix}/signin` &&
        url.searchParams.get("returnTo") === `${copy.prefix}/settings`,
    );
  });

  test(`Settings opens from notifications and the avatar menu in ${copy.locale}`, async ({
    page,
  }) => {
    await page.goto(`${copy.prefix}/notifications`);
    await expect(
      page.getByRole("link", { name: copy.title, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: copy.otherLanguage, exact: true }),
    ).toHaveCount(0);
    await page.getByRole("link", { name: copy.title, exact: true }).click();
    await expect(page).toHaveURL(
      (url) => url.pathname === `${copy.prefix}/settings`,
    );
    await expect(
      page.getByRole("heading", { name: copy.title, level: 1 }),
    ).toBeVisible();
    await expect(page.getByText(copy.note, { exact: true })).toBeVisible();

    await page.goto(`${copy.prefix}/support`);
    await page.getByRole("button", { name: copy.accountMenu }).click();
    const dialog = page.getByRole("dialog", { name: copy.accountMenu });
    await expect(
      dialog.getByRole("link", { name: copy.profile, exact: true }),
    ).toHaveAttribute("href", `${copy.prefix}/user`);
    await dialog.getByRole("link", { name: copy.title, exact: true }).click();
    await expect(
      page.getByRole("heading", { name: copy.title, level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("contentinfo").getByRole("link", {
        name: copy.otherLanguage,
        exact: true,
      }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: copy.menu }).click();
    await expect(
      page.getByRole("dialog").getByRole("link", {
        name: copy.otherLanguage,
        exact: true,
      }),
    ).toHaveCount(0);
  });

  test(`Settings saves the account language and switches from ${copy.locale}`, async ({
    page,
  }) => {
    await page.goto(`${copy.prefix}/settings?from=notifications#language`);
    await expect(
      page.getByRole("heading", { name: copy.title, level: 1 }),
    ).toBeVisible();
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/me/locale" &&
        response.request().method() === "PUT",
    );
    await page
      .getByRole("link", { name: copy.otherLanguage, exact: true })
      .click();
    const response = await saved;
    expect(response.ok(), await response.text()).toBeTruthy();
    expect(response.request().postDataJSON()).toEqual({
      locale: copy.nextLocale,
    });
    // The real save API responds only after persisting the account language.
    expect(await response.json()).toEqual({ locale: copy.nextLocale });
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `${copy.nextPrefix}/settings` &&
        url.search === "?from=notifications" &&
        url.hash === "#language",
    );
    await expect(page.locator("html")).toHaveAttribute("lang", copy.nextLocale);
    await expect(
      page.getByRole("heading", { name: copy.nextTitle, level: 1 }),
    ).toBeVisible();
  });

  guestTest(
    `visitors retain language switches in ${copy.locale}`,
    async ({ page, viewport }) => {
      await page.goto(`${copy.prefix}/support`);
      await expect(
        page.getByRole("contentinfo").getByRole("link", {
          name: copy.otherLanguage,
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", {
          name: copy.otherLanguage,
          exact: true,
        }),
      ).toHaveCount((viewport?.width ?? 0) >= 640 ? 2 : 1);
      await expect(
        page.getByRole("button", { name: copy.accountMenu }),
      ).toHaveCount(0);
      await page.getByRole("button", { name: copy.menu }).click();
      const dialog = page.getByRole("dialog");
      await expect(
        dialog.getByRole("link", { name: copy.otherLanguage, exact: true }),
      ).toBeVisible();
      await expect(dialog.locator('a[href$="/settings"]')).toHaveCount(0);
    },
  );
}

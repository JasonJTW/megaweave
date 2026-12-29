import { expect, test } from "./fixtures/base";
import zhTW from "../messages/zh-TW.json";

// Google's own window can't be driven in a test. These are the cases where it never opens, which
// used to do nothing at all.
const copy = zhTW.Auth;

for (const [path, button] of [
  ["/signin", copy.logInWithGoogle],
  ["/signup", "Google"],
] as const) {
  test(`${path}: says so, with a reference, when Google's script is blocked`, async ({
    page,
  }) => {
    await page.route("https://accounts.google.com/**", (route) =>
      route.abort(),
    );
    await page.goto(path);
    await page.getByRole("button", { name: button, exact: true }).click();

    await expect(page.getByText(copy.googleUnavailable)).toContainText(
      /問題代碼：[2-9A-Z]{6}/,
    );
  });
}

test("says so without a reference when the report gets no answer", async ({
  page,
}) => {
  await page.route("https://accounts.google.com/**", (route) => route.abort());
  await page.route("**/api/signin/problem", () => {}); // never answered
  await page.goto("/signin");
  await page
    .getByRole("button", { name: copy.logInWithGoogle, exact: true })
    .click();

  await expect(
    page.getByText(copy.googleUnavailable, { exact: true }),
  ).toBeVisible();
});

test.describe("inside LINE", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/15.1.0",
  });

  test("offers to open the page in the phone's browser, keeping the way back", async ({
    page,
  }) => {
    await page.goto("/signin?returnTo=%2Fuser");
    await page
      .getByRole("button", { name: copy.logInWithGoogle, exact: true })
      .click();

    await expect(
      page.getByText(copy.googleInApp.replace("{app}", "LINE")),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: copy.openInBrowser }),
    ).toHaveAttribute("href", /returnTo=%2Fuser&openExternalBrowser=1/);
  });
});

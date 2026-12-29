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

  test("passes the click on to Google like any browser, and reports where it was", async ({
    page,
  }) => {
    await page.route("https://accounts.google.com/**", (route) =>
      route.abort(),
    );
    const report = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/signin/problem") &&
        request.postDataJSON().problem === "in_app_browser",
    );
    await page.goto("/signin");
    await page
      .getByRole("button", { name: copy.logInWithGoogle, exact: true })
      .click();

    await report;
    await expect(page.getByText(copy.googleUnavailable)).toBeVisible();
  });

  test("a click reaches Google's own button", async ({ page }) => {
    // Google's script, reduced to the button it renders
    await page.route("https://accounts.google.com/gsi/client**", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `window.google = { accounts: { id: {
          initialize() {}, prompt() {}, cancel() {},
          renderButton(parent) {
            parent.innerHTML = '<div role="button"></div>';
            parent.firstChild.onclick = () => { document.title = "clicked"; };
          },
        } } };`,
      }),
    );
    await page.goto("/signin");
    await expect(page.locator('.hidden [role="button"]')).toBeAttached();
    await page
      .getByRole("button", { name: copy.logInWithGoogle, exact: true })
      .click();

    await expect(page).toHaveTitle("clicked");
    await expect(page.getByText(copy.googleUnavailable)).toBeHidden();
  });
});

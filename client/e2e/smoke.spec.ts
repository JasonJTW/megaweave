import { test, expect } from "./fixtures/base";

test.describe("smoke", () => {
  test("home page renders", async ({ page }) => {
    const response = await page.goto("/");
    expect(response?.ok()).toBeTruthy();
    await expect(page.locator("body")).toBeVisible();
  });

  test("home page refuses to be framed by another site", async ({
    request,
  }) => {
    const response = await request.get("/");
    expect(response.headers()["content-security-policy"]).toContain(
      "frame-ancestors 'none'",
    );
  });

  test("protected route redirects guest to signin with returnTo", async ({
    page,
  }) => {
    await page.goto("/messages");
    await expect(page).toHaveURL(/\/signin\?returnTo=%2Fmessages/);
  });

  // WebKit scrolls a target into view with the page's scroll-behavior. A smooth scroll
  // is still moving when Playwright clicks, so the click can land beside the button
  // and the form never submits. The suite runs with reducedMotion "reduce" (see
  // playwright.config.ts), which must turn smooth scrolling off.
  test("scrolls instantly only when the visitor prefers reduced motion", async ({
    page,
  }) => {
    await page.goto("/");
    const scrollBehavior = () =>
      page.evaluate(
        () => getComputedStyle(document.documentElement).scrollBehavior,
      );

    expect(await scrollBehavior()).toBe("auto");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(await scrollBehavior()).toBe("smooth");
  });
});

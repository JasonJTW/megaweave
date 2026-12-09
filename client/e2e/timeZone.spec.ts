import { randomUUID } from "crypto";
import { API_URL, test, expect } from "./fixtures/auth";

test.describe("Taipei post dates outside Taiwan", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test("shows the Taipei expiry date in both languages without hydration errors", async ({
    page,
  }) => {
    // 16:30 UTC is 00:30 the next day in Taipei and still the previous day in LA,
    // in both standard and daylight saving time. Keep the post safely in the future.
    const expiresAt = new Date(Date.now() + 30 * 86_400_000);
    expiresAt.setUTCHours(16, 30, 0, 0);
    const title = `E2E timezone ${randomUUID().slice(0, 8)}`;
    const response = await page.request.post(`${API_URL}/api/posts`, {
      data: {
        title,
        content: "Created by Playwright to verify Taipei dates",
        type: "share",
        categoryId: 1,
        conditionLevel: 2,
        expiresAt: expiresAt.toISOString(),
      },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    const { public_id: publicId } = (await response.json()).post;

    const errors: string[] = [];
    const collectError = (message: string) => {
      if (/ENVIRONMENT_FALLBACK|hydrat|#(?:418|423|425)\b/i.test(message)) {
        errors.push(message);
      }
    };
    page.on("console", (message) => collectError(message.text()));
    page.on("pageerror", (error) => collectError(error.message));

    for (const [locale, prefix] of [
      ["zh-TW", ""],
      ["en", "/en"],
    ] as const) {
      const expectedDate = new Intl.DateTimeFormat(locale, {
        dateStyle: "long",
        timeZone: "Asia/Taipei",
      }).format(expiresAt);
      const previousDate = new Intl.DateTimeFormat(locale, {
        dateStyle: "long",
        timeZone: "America/Los_Angeles",
      }).format(expiresAt);
      expect(expectedDate).not.toBe(previousDate);

      await page.goto(`${prefix}/item/${publicId}`);
      await expect(
        page.getByRole("heading", { name: title, exact: true, level: 1 }),
      ).toBeVisible();
      await expect(page.getByText(expectedDate, { exact: true })).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expect(page.getByText(previousDate, { exact: true })).toHaveCount(
        0,
      );
      expect(errors).toEqual([]);
    }
  });
});

import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/base";
import zhTW from "../messages/zh-TW.json";
import en from "../messages/en.json";

// Same placeholder wallet as client/e2e.env.
const WALLET = {
  address: "0xE2E0000000000000000000000000000000000001",
  network: "Polygon",
  token: "USDC",
};

const LOCALES = [
  { locale: "zh-TW", prefix: "", messages: zhTW },
  { locale: "en", prefix: "/en", messages: en },
] as const;

/**
 * Replaces the clipboard so the test sees what the page copies, the same way
 * in every browser. `fail` makes writeText reject, as a denied permission or
 * an insecure context does.
 */
async function stubClipboard(page: Page, fail: boolean) {
  await page.addInitScript((shouldFail) => {
    const copied: string[] = [];
    Object.defineProperty(window, "__copied", { value: copied });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          if (shouldFail) return Promise.reject(new Error("denied"));
          copied.push(text);
          return Promise.resolve();
        },
      },
    });
  }, fail);
}

const copiedTexts = (page: Page) =>
  page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);

for (const { locale, prefix, messages } of LOCALES) {
  const t = messages.Support.wallet;

  test.describe(`support page (${locale})`, () => {
    test.skip(
      !!process.env.E2E_BASE_URL,
      "relies on the E2E wallet in e2e.env",
    );

    test("shows the configured wallet", async ({ page }) => {
      await page.goto(`${prefix}/support`);
      await expect(
        page.getByText(WALLET.address, { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText(WALLET.network, { exact: true }),
      ).toBeVisible();
      await expect(page.getByText(WALLET.token, { exact: true })).toBeVisible();
    });

    test("copies the exact address and confirms each copy", async ({
      page,
    }) => {
      await stubClipboard(page, false);
      await page.goto(`${prefix}/support`);
      const copy = page.getByRole("button", { name: t.copy });
      const status = page.getByRole("status");

      await copy.click();
      await expect(status).toHaveText(t.copied);
      expect(await copiedTexts(page)).toEqual([WALLET.address]);

      // A repeated copy renders a fresh message, so it is announced again.
      const first = await status.locator("span").elementHandle();
      await copy.click();
      await expect(status).toHaveText(t.copied);
      expect(await first!.evaluate((node) => node.isConnected)).toBe(false);
      expect(await copiedTexts(page)).toEqual([WALLET.address, WALLET.address]);
    });

    test("selects the address when the clipboard refuses", async ({ page }) => {
      await stubClipboard(page, true);
      await page.goto(`${prefix}/support`);

      await page.getByRole("button", { name: t.copy }).click();
      await expect(page.getByRole("status")).toHaveText(t.copyFailed);
      expect(
        await page.evaluate(() => window.getSelection()?.toString().trim()),
      ).toBe(WALLET.address);
    });
  });
}

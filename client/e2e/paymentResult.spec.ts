import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/auth";

const TRADE_NO = "E2E_POLLING";
const ORDER_ID = "E2E_ORDER";
const STATUS_URL = `**/api/payments/status/${TRADE_NO}`;

type Outcome = "AWAITING_PAYMENT" | "DISPATCHED";

/** Answers the status endpoint with `outcome`, which a test can change while the page polls */
async function routeStatus(page: Page) {
  const status = { outcome: "AWAITING_PAYMENT" as Outcome, requests: 0 };
  await page.route(STATUS_URL, async (route) => {
    status.requests += 1;
    await route.fulfill({ json: statusBody(status.outcome) });
  });
  return status;
}

/** Holds the status endpoint's responses until `respond`, then answers DISPATCHED */
async function holdDispatched(page: Page) {
  let respond = () => {};
  const released = new Promise<void>((resolve) => (respond = resolve));
  await page.route(STATUS_URL, async (route) => {
    await released;
    await route.fulfill({ json: statusBody("DISPATCHED") });
  });
  return { respond };
}

function statusBody(outcome: Outcome) {
  const dispatched = outcome === "DISPATCHED";
  return {
    success: true,
    isPaid: dispatched,
    outcome,
    amount: 100,
    lalamoveOrderId: dispatched ? ORDER_ID : null,
  };
}

const openResult = (page: Page) =>
  page.goto(`/delivery/payment-result?MerchantTradeNo=${TRADE_NO}`);

const checkingHeading = (page: Page) =>
  page.getByRole("heading", { name: "正在確認付款與媒合司機⋯" });

/** Leaves through the navbar logo: a client-side navigation, so the page's timers survive it */
async function goHome(page: Page) {
  await page.getByRole("link", { name: "megaweaving", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/");
}

// Longer than one poll (1.5 s) plus the redirect delay (1.5 s)
const SETTLE_MS = 5000;

test.describe("payment result polling", { tag: "@one-browser" }, () => {
  test("stops when the user leaves the page", async ({ page }) => {
    const status = await routeStatus(page);
    await openResult(page);
    await expect(checkingHeading(page)).toBeVisible();
    // The second request proves the page is polling
    await expect.poll(() => status.requests).toBeGreaterThan(1);

    await goHome(page);
    const requestsOnLeaving = status.requests;
    await page.waitForTimeout(SETTLE_MS);
    expect(status.requests).toBe(requestsOnLeaving);
  });

  test("does not redirect a user who left before the driver was dispatched", async ({
    page,
  }) => {
    const status = await routeStatus(page);
    await openResult(page);
    await expect.poll(() => status.requests).toBeGreaterThan(0);

    await goHome(page);
    status.outcome = "DISPATCHED";
    await page.waitForTimeout(SETTLE_MS);
    expect(new URL(page.url()).pathname).toBe("/");
  });

  test("ignores a status response that arrives after the user left", async ({
    page,
  }) => {
    const { respond } = await holdDispatched(page);
    const request = page.waitForRequest(STATUS_URL);
    await openResult(page);
    await request;

    await goHome(page);
    respond();
    await page.waitForTimeout(SETTLE_MS);
    expect(new URL(page.url()).pathname).toBe("/");
  });

  // The footer switcher is for guests; signed-in users get this page's prompt
  test.describe("with an English browser", () => {
    test.use({
      locale: "en-US",
      extraHTTPHeaders: { "Accept-Language": "en-US,en;q=0.9" },
    });

    test("still redirects after a language switch on the paid screen", async ({
      page,
    }) => {
      // Coming back from ECPay's ClientBackURL: the trade number is only in session storage
      await page.addInitScript((tradeNo) => {
        if (sessionStorage.getItem("e2e-trade-no-set")) return;
        sessionStorage.setItem("e2e-trade-no-set", "1");
        sessionStorage.setItem("lastMerchantTradeNo", tradeNo);
      }, TRADE_NO);
      // Other specs share this account, so don't save the language on it
      await page.route("**/api/me/locale", (route) =>
        route.fulfill({ json: { locale: "en" } }),
      );
      await page.clock.install();
      const { respond } = await holdDispatched(page);
      const request = page.waitForRequest(STATUS_URL);
      await page.goto("/delivery/payment-result");
      await request;

      // Stop the clock so the redirect stays pending while the language changes
      await page.clock.pauseAt(Date.now() + 60_000);
      respond();
      await expect(
        page.getByRole("heading", { name: "付款成功！" }),
      ).toBeVisible();
      await page
        .getByRole("complementary", { name: "Switch to English?" })
        .getByRole("button", { name: "Switch" })
        .click();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");

      await page.clock.resume();
      await expect(page).toHaveURL(
        (url) => url.pathname === `/en/delivery/${ORDER_ID}`,
      );
    });
  });
});

import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/base";
import { test as signedInTest } from "./fixtures/auth";

test.describe("locale routing", { tag: "@one-browser" }, () => {
  test("/ renders the zh-TW site", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-TW");
    await expect(
      page.getByRole("button", { name: "開啟主選單" }),
    ).toBeAttached();
    await expect(page.getByRole("link", { name: "隱私權政策" })).toBeAttached();
  });

  test("/en renders the English site", async ({ page }) => {
    await page.goto("/en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(
      page.getByRole("button", { name: "Open menu" }),
    ).toBeAttached();
    await expect(
      page.getByRole("link", { name: "Privacy Policy" }),
    ).toBeAttached();
  });

  test("guest on /en/messages is sent to the English sign-in with returnTo", async ({
    page,
  }) => {
    await page.goto("/en/messages");
    await expect(page).toHaveURL(/\/en\/signin\?returnTo=%2Fen%2Fmessages$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });

  test("/zh-TW prefix redirects to the unprefixed URL", async ({ page }) => {
    await page.goto("/zh-TW/about");
    await expect(page).toHaveURL((url) => url.pathname === "/about");
  });

  test.describe("with an English browser", () => {
    test.use({
      locale: "en-US",
      extraHTTPHeaders: { "Accept-Language": "en-US,en;q=0.9" },
    });

    test("/ is not redirected to /en", async ({ page }) => {
      await page.goto("/");
      await expect(page).toHaveURL((url) => url.pathname === "/");
      await expect(page.locator("html")).toHaveAttribute("lang", "zh-TW");
    });
  });
});

test.describe("language switcher", () => {
  test("footer switcher keeps the page, query and hash in the other language", async ({
    page,
  }) => {
    await page.goto("/about?ref=e2e#our-team");
    // The page renders after the team loads; clicking the footer before that
    // races the whole page growing above it
    await expect(page.locator("#our-team")).toBeVisible();
    await page
      .getByRole("contentinfo")
      .getByRole("link", { name: "English" })
      .click();
    await expect(page).toHaveURL(/\/en\/about\?ref=e2e#our-team$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");

    await page
      .getByRole("contentinfo")
      .getByRole("link", { name: "繁體中文" })
      .click();
    await expect(page).toHaveURL(/\/about\?ref=e2e#our-team$/);
    await expect(page).toHaveURL((url) => !url.pathname.startsWith("/en"));
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-TW");
  });

  test("menu switcher moves to the English page", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "開啟主選單" }).click();
    await page
      .getByRole("dialog")
      .getByRole("link", { name: "English" })
      .click();
    await expect(page).toHaveURL((url) => url.pathname === "/en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });
});

test.describe("Switch to English prompt", () => {
  const prompt = (page: Page) =>
    page.getByRole("complementary", { name: "Switch to English?" });

  // The prompt is decided after hydration; settle first so absence checks mean something
  const expectNoPrompt = async (page: Page) => {
    await page.waitForLoadState("networkidle");
    await expect(prompt(page)).toHaveCount(0);
  };

  test("is not shown to a browser that prefers Chinese", async ({ page }) => {
    await page.goto("/about");
    await expectNoPrompt(page);
  });

  test.describe("with an English browser", () => {
    test.use({
      locale: "en-US",
      extraHTTPHeaders: { "Accept-Language": "en-US,en;q=0.9" },
    });

    test("is offered on zh-TW pages and leads to the English page", async ({
      page,
    }) => {
      await page.goto("/about");
      await prompt(page).getByRole("button", { name: "Switch" }).click();
      await expect(page).toHaveURL((url) => url.pathname === "/en/about");
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
    });

    test("is not offered in reverse on English pages", async ({ page }) => {
      await page.goto("/en/about");
      await expectNoPrompt(page);
    });

    test("stays dismissed without redirecting", async ({ page }) => {
      await page.goto("/about");
      await prompt(page).getByRole("button", { name: "Dismiss" }).click();
      await expect(prompt(page)).toHaveCount(0);

      await page.goto("/");
      await expect(page).toHaveURL((url) => url.pathname === "/");
      await expect(page.locator("html")).toHaveAttribute("lang", "zh-TW");
      await expectNoPrompt(page);
    });
  });
});

test.describe("localized metadata", { tag: "@one-browser" }, () => {
  test("/ has a zh-TW title and hreflang alternates", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/免費物品交換與共享平台/);
    await expect(
      page.locator('link[rel="alternate"][hreflang="zh-TW"]'),
    ).toHaveAttribute("href", /\/$|localhost:3100$/);
    await expect(
      page.locator('link[rel="alternate"][hreflang="en"]'),
    ).toHaveAttribute("href", /\/en$/);
    await expect(
      page.locator('link[rel="alternate"][hreflang="x-default"]'),
    ).toHaveAttribute("href", /localhost:3100$/);
  });

  test("/en has an English title and hreflang alternates", async ({ page }) => {
    await page.goto("/en");
    await expect(page).toHaveTitle(/free item exchange and sharing/i);
    await expect(
      page.locator('link[rel="alternate"][hreflang="en"]'),
    ).toHaveAttribute("href", /\/en$/);
    await expect(
      page.locator('link[rel="alternate"][hreflang="x-default"]'),
    ).toHaveAttribute("href", /localhost:3100$/);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      /\/en$/,
    );
  });

  test("a sub page localizes its title and canonical per language", async ({
    page,
  }) => {
    await page.goto("/about");
    await expect(page).toHaveTitle(/關於我們/);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      /\/about$/,
    );

    await page.goto("/en/about");
    await expect(page).toHaveTitle(/About Us/);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      /\/en\/about$/,
    );
  });

  test("the sitemap index links legal shards with bilingual public pages", async ({
    request,
  }) => {
    const response = await request.get("/sitemap.xml");
    expect(response.status()).toBe(200);
    const index = await response.text();
    expect(index).toContain(
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    );
    const urls = [...index.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      (match) => match[1],
    );
    expect(urls.length).toBeGreaterThan(0);
    const shards: string[] = [];
    for (const url of urls) {
      const shard = await request.get(url);
      expect(shard.status()).toBe(200);
      const xml = await shard.text();
      expect(xml).toMatch(
        /<urlset[^>]+xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9"/,
      );
      expect(xml).toContain("</urlset>");
      expect((xml.match(/<url>/g) ?? []).length).toBeLessThanOrEqual(20000);
      expect(xml).not.toContain("/messages");
      expect(xml).not.toContain("/Card");
      expect(xml).not.toContain("/profile/");
      shards.push(xml);
    }
    const staticShard = shards.find((xml) =>
      xml.includes("<loc>https://localhost:3100</loc>"),
    );
    expect(staticShard).toBeDefined();
    for (const path of [
      "",
      "/en",
      "/about",
      "/en/about",
      "/tinder",
      "/en/tinder",
    ]) {
      expect(staticShard).toContain(`<loc>https://localhost:3100${path}</loc>`);
    }
    expect(staticShard).toContain('hreflang="x-default"');
  });
});

test.describe("marketing pages", { tag: "@one-browser" }, () => {
  test("/about renders in the page language", async ({ page }) => {
    await page.goto("/about");
    await expect(
      page.getByRole("heading", { name: "我們的夥伴" }),
    ).toBeVisible();

    await page.goto("/en/about");
    await expect(
      page.getByRole("heading", { name: "OUR PARTNER" }),
    ).toBeVisible();
  });

  test("/install renders in the page language", async ({ page }) => {
    await page.goto("/install");
    await expect(
      page.getByRole("heading", { name: "加入主畫面？" }),
    ).toBeVisible();

    await page.goto("/en/install");
    await expect(
      page.getByRole("heading", { name: "Add to Home Screen?" }),
    ).toBeVisible();
  });

  test("/install stays open inside the installed app", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "standalone", {
        configurable: true,
        get: () => true,
      });
    });
    let leftInstall = false;
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame() && new URL(frame.url()).pathname === "/") {
        leftInstall = true;
      }
    });

    await page.goto("/install");
    await page.waitForLoadState("networkidle");

    await expect(
      page.getByRole("heading", { name: "加入主畫面？" }),
    ).toBeVisible();
    expect(leftInstall).toBe(false);
  });

  test("/earthday renders in the page language", async ({ page }) => {
    await page.goto("/earthday");
    await expect(
      page.getByRole("heading", { name: "關於大量交織" }),
    ).toBeVisible();
    await expect(page.getByText("都能在社群中互相連結")).toBeVisible();

    await page.goto("/en/earthday");
    await expect(
      page.getByRole("heading", { name: "About megaweaving" }),
    ).toBeVisible();
    await expect(page.getByText("began as a Facebook group")).toBeVisible();
  });
});

test.describe("onboarding tour", () => {
  // The shared fixture marks the tour as seen; a first-time visitor still gets it
  const asFirstVisit = (page: Page) =>
    page.addInitScript(() =>
      window.localStorage.removeItem("megaweave_tour_seen"),
    );

  test("greets a first-time visitor in the page language", async ({ page }) => {
    await asFirstVisit(page);
    await page.goto("/");
    await expect(page.getByRole("button", { name: "關閉導覽" })).toBeVisible();
    await expect(page.getByText("促進資源共享與循環的平台")).toBeVisible();
  });

  test("greets a first-time visitor in English under /en", async ({ page }) => {
    await asFirstVisit(page);
    await page.goto("/en");
    await expect(
      page.getByRole("button", { name: "Close tour" }),
    ).toBeVisible();
    await expect(
      page.getByText("a platform for resources sharing"),
    ).toBeVisible();
  });
});

signedInTest.describe("account pages", { tag: "@one-browser" }, () => {
  signedInTest("/history renders in the page language", async ({ page }) => {
    await page.goto("/history");
    await expect(
      page.getByRole("heading", { name: "瀏覽紀錄", level: 1 }),
    ).toBeVisible();

    await page.goto("/en/history");
    await expect(
      page.getByRole("heading", { name: "Viewing History", level: 1 }),
    ).toBeVisible();
  });

  signedInTest(
    "/notifications renders in the page language",
    async ({ page }) => {
      await page.goto("/notifications");
      await expect(
        page.getByRole("heading", { name: "通知", level: 1 }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "全部標為已讀" }),
      ).toBeVisible();

      await page.goto("/en/notifications");
      await expect(
        page.getByRole("heading", { name: "Notifications", level: 1 }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Mark all as read" }),
      ).toBeVisible();
    },
  );
});

signedInTest.describe("payment result", () => {
  signedInTest(
    "payment result without a trade number offers recovery without a status request",
    async ({ page }) => {
      await page.addInitScript(() => {
        sessionStorage.removeItem("lastMerchantTradeNo");
      });
      const statusRequests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes("/api/payments/status/")) {
          statusRequests.push(request.url());
        }
      });

      await page.goto("/delivery/payment-result");
      await expect(
        page.getByRole("heading", { name: "結果確認中" }),
      ).toBeVisible();
      await expect(
        page.getByText(
          "尚未收到綠界的付款結果。若您已完成付款，結果會以站內通知與 Email 告知您；若付款失敗，您不會被扣款。",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "返回重新下單" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "回首頁", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "正在確認付款與媒合司機⋯" }),
      ).not.toBeVisible();
      expect(statusRequests).toEqual([]);
    },
  );

  signedInTest(
    "payment result without a trade number keeps recovery in English",
    async ({ page }) => {
      await page.addInitScript(() => {
        sessionStorage.removeItem("lastMerchantTradeNo");
      });
      const statusRequests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes("/api/payments/status/")) {
          statusRequests.push(request.url());
        }
      });

      await page.goto("/en/delivery/payment-result");
      await expect(
        page.getByRole("heading", { name: "Still confirming" }),
      ).toBeVisible();
      await expect(
        page.getByText(
          "We haven't received the payment result from ECPay yet. If you completed the payment, we'll let you know by in-app notification and email. If the payment failed, you have not been charged.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Back to try again" }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", {
          name: "Confirming payment and finding a driver...",
        }),
      ).not.toBeVisible();
      await page.getByRole("button", { name: "Back to home" }).click();
      await expect(page).toHaveURL((url) => url.pathname === "/en");
      expect(statusRequests).toEqual([]);
    },
  );

  signedInTest(
    "payment result recovers the trade number from session storage",
    async ({ page }) => {
      await page.addInitScript(() => {
        sessionStorage.setItem("lastMerchantTradeNo", "E2E_UNKNOWN");
      });
      const statusRequest = page.waitForRequest(
        (request) =>
          request.method() === "GET" &&
          new URL(request.url()).pathname ===
            "/api/payments/status/E2E_UNKNOWN",
      );

      await page.goto("/delivery/payment-result");
      await statusRequest;
      await expect(
        page.getByRole("heading", { name: "付款未完成" }),
      ).toBeVisible();
    },
  );

  signedInTest(
    "payment result renders in the page language",
    async ({ page }) => {
      // An unknown trade number has no payment record, so the page settles on the unpaid result
      await page.goto("/delivery/payment-result?MerchantTradeNo=E2E_UNKNOWN");
      await expect(
        page.getByRole("heading", { name: "付款未完成" }),
      ).toBeVisible();

      await page.goto(
        "/en/delivery/payment-result?MerchantTradeNo=E2E_UNKNOWN",
      );
      await expect(
        page.getByRole("heading", { name: "Payment not completed" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Back to home" }),
      ).toBeVisible();
    },
  );
});

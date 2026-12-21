import path from "path";
import type { APIRequestContext } from "@playwright/test";
import { randomUUID } from "crypto";
import { request as playwrightRequest } from "@playwright/test";
import { API_URL, test, expect } from "./fixtures/auth";
import zhTW from "../messages/zh-TW.json";
import { PUSH_INVITATION_KEY } from "./fixtures/base";

test.describe("chat popup", () => {
  let publicId: string;
  let authorName: string;
  let recipientState: Awaited<ReturnType<APIRequestContext["storageState"]>>;

  // The test user can't message their own post, so each test gets a post
  // from a freshly signed-up author.
  test.beforeEach(async () => {
    const unique = randomUUID().slice(0, 8);
    authorName = `e2e-author-${unique}`;

    const author = await playwrightRequest.newContext({
      ignoreHTTPSErrors: true,
    });
    try {
      const signup = await author.post(`${API_URL}/api/signup`, {
        data: {
          username: authorName,
          email: `${authorName}@megaweave.test`,
          password: "e2e-password-123",
        },
      });
      expect(signup.ok(), await signup.text()).toBeTruthy();

      const res = await author.post(`${API_URL}/api/posts`, {
        data: {
          title: `E2E Chat ${unique}`,
          content: "Created by Playwright",
          type: "share",
          categoryId: 1,
          conditionLevel: 2,
          expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          // Parallel workers inserting the same place_id race on the locations table
          place_id: `e2e-taipei-101-${unique}`,
          location_name: "Taipei 101",
          full_address: "台北市信義區信義路五段7號",
          city: "台北市",
          lat: 25.0339,
          lng: 121.5645,
        },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      ({ public_id: publicId } = (await res.json()).post);
      recipientState = await author.storageState();
    } finally {
      await author.dispose();
    }
  });

  test("sends a staged chat image from the UI and renders it for the recipient", async ({
    page,
    browser,
  }) => {
    test.setTimeout(60_000);
    const currentUser = page.waitForResponse(
      (res) => res.url().endsWith("/api/currentUser") && res.ok(),
    );
    await page.goto(`/item/${publicId}`);
    await currentUser;
    await page
      .getByRole("button", { name: zhTW.Comments.messageAboutItem })
      .filter({ visible: true })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { level: 2, name: authorName }),
    ).toBeVisible({ timeout: 15_000 });
    const composer = page.locator("form").filter({
      has: page.getByPlaceholder(zhTW.Chat.popupPlaceholder),
    });
    await composer
      .locator('input[type="file"]')
      .setInputFiles(path.join(__dirname, "fixtures/files/sample.jpg"));
    const sent = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/messages" &&
        res.request().method() === "POST",
    );
    await composer.locator('button[type="submit"]').click();
    const response = await sent;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON().stagingKeys).toEqual([
      expect.stringMatching(/^staging\/messages\/[\w.-]+$/),
    ]);
    const { conversationId } = await response.json();

    const recipient = await browser.newContext({
      storageState: recipientState,
      ignoreHTTPSErrors: true,
      locale: "zh-TW",
      extraHTTPHeaders: { "Accept-Language": "zh-TW,zh;q=0.9" },
    });
    try {
      await recipient.addInitScript(() => {
        window.localStorage.setItem("megaweave_tour_seen", "true");
      });
      const recipientPage = await recipient.newPage();
      await recipientPage.clock.install();
      let initialImageFailed = false;
      let imagesReady = false;
      // Exercise the recipient's retry even when this worker finishes before navigation.
      await recipientPage.route(
        (url) =>
          /\/messages\/[^/?]+\.webp$/.test(url.pathname) ||
          (url.pathname === "/_next/image" &&
            (url.searchParams.get("url") ?? "").includes("/messages/")),
        async (route) => {
          if (
            !imagesReady ||
            !new URL(route.request().url()).searchParams.has("retry")
          ) {
            initialImageFailed = true;
            await route.fulfill({
              status: 404,
              body: "Image is still processing",
            });
          } else {
            await route.continue();
          }
        },
      );
      await recipientPage.goto(
        `${new URL(page.url()).origin}/messages/${conversationId}`,
      );
      const image = recipientPage.getByAltText(zhTW.Chat.attachmentAlt);
      await expect(image).toBeVisible({ timeout: 15_000 });
      await image.locator("..").click();
      const fullImage = recipientPage.getByAltText(zhTW.Chat.fullSizeImageAlt);
      await expect(fullImage).toBeVisible();
      // The fake clock only fires timers that exist when it jumps: wait until
      // the failed load has armed the next retry (not just img.complete).
      const retryArmed = () =>
        expect(fullImage).toHaveAttribute("data-retry-status", "retrying");
      // Keep storage unavailable past the original 30-second retry budget.
      for (let attempt = 1; attempt <= 5; attempt++) {
        await retryArmed();
        await recipientPage.clock.fastForward(2000 * 2 ** (attempt - 1) + 200);
        await expect(fullImage).toHaveAttribute(
          "src",
          new RegExp(`[?&]retry=${attempt}$`),
        );
      }
      await retryArmed();
      const storedImageUrl = new URL((await fullImage.getAttribute("src"))!);
      storedImageUrl.search = "";
      await expect
        .poll(
          async () =>
            (
              await recipientPage.request.get(storedImageUrl.toString())
            ).status(),
          { timeout: 45_000 },
        )
        .toBe(200);
      imagesReady = true;
      // A repaired queue upload may become ready at the next 15-minute pass.
      await recipientPage.clock.fastForward(15 * 60_000);
      await expect(fullImage).toHaveAttribute("src", /[?&]retry=6$/);
      await expect
        .poll(
          async () =>
            fullImage.evaluate(
              (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
            ),
          { timeout: 45_000 },
        )
        .toBe(true);
      await expect(image).toHaveAttribute("src", /[?&]retry=/, {
        timeout: 15_000,
      });
      await expect
        .poll(
          async () =>
            image.evaluate(
              (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
            ),
          { timeout: 45_000 },
        )
        .toBe(true);
      expect(initialImageFailed).toBe(true);
    } finally {
      await recipient.close();
    }
  });

  test("opens from the item comments, survives a reload, and closes", async ({
    page,
  }) => {
    const header = page.getByRole("heading", { level: 2, name: authorName });
    const closeButton = page.getByRole("button", { name: zhTW.Chat.close });

    // Clicking before the session is loaded redirects to /signin
    const currentUser = page.waitForResponse(
      (res) => res.url().endsWith("/api/currentUser") && res.ok(),
    );
    // The dev server compiles the post page on first visit
    await page.goto(`/item/${publicId}`, { timeout: 30_000 });
    await currentUser;

    await page
      .getByRole("button", { name: zhTW.Comments.messageAboutItem })
      .filter({ visible: true })
      .first()
      .click();

    await expect(header).toBeVisible({ timeout: 15_000 });
    // Opening from a post seeds the weaving draft, which shows the post card
    await expect(page.getByText(zhTW.Chat.postInfo.selectedAll)).toBeVisible();

    // Popup state is restored from sessionStorage after a reload
    await page.reload();
    await expect(header).toBeVisible({ timeout: 15_000 });

    await closeButton.click();
    await expect(header).toBeHidden();

    // Closing clears the persisted state, so the popup stays closed
    await page.reload();
    await expect(
      page
        .getByRole("button", { name: zhTW.Comments.messageAboutItem })
        .first(),
    ).toBeAttached({ timeout: 15_000 });
    await expect(header).toBeHidden();
  });

  test("invites to turn on Push after the first message, once", async ({
    page,
    context,
    browserName,
  }) => {
    // Every other spec starts with the invitation dismissed (fixtures/base): this one
    // starts fresh, once per tab, so a reload keeps what the page stored
    await context.addInitScript((key) => {
      if (sessionStorage.getItem("e2e-push-invitation")) return;
      sessionStorage.setItem("e2e-push-invitation", "1");
      localStorage.setItem(
        key,
        JSON.stringify({ dismissed: false, passed: [] }),
      );
    }, PUSH_INVITATION_KEY);
    // WebKit runs as an iPhone in a Safari tab: Push needs the home-screen app there.
    // Chromium can turn Push on once notifications are allowed
    const ios = browserName === "webkit";
    if (!ios) await context.grantPermissions(["notifications"]);

    const currentUser = page.waitForResponse(
      (res) => res.url().endsWith("/api/currentUser") && res.ok(),
    );
    await page.goto(`/item/${publicId}`, { timeout: 30_000 });
    await currentUser;
    await page
      .getByRole("button", { name: zhTW.Comments.messageAboutItem })
      .filter({ visible: true })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { level: 2, name: authorName }),
    ).toBeVisible({ timeout: 15_000 });

    const composer = page.locator("form").filter({
      has: page.getByPlaceholder(zhTW.Chat.popupPlaceholder),
    });
    const send = async (text: string) => {
      const sent = page.waitForResponse(
        (res) =>
          new URL(res.url()).pathname === "/api/messages" &&
          res.request().method() === "POST",
      );
      await composer.getByPlaceholder(zhTW.Chat.popupPlaceholder).fill(text);
      await composer.locator('button[type="submit"]').click();
      expect((await sent).status()).toBe(201);
    };
    const invitation = page.getByRole("complementary", {
      name: zhTW.PushInvitation.title,
    });

    await send("Is it still available?");
    await expect(invitation).toBeVisible({ timeout: 15_000 });
    if (ios) {
      await expect(
        invitation.getByRole("link", { name: zhTW.PushInvitation.install }),
      ).toHaveAttribute("href", "/install");
    } else {
      await expect(
        invitation.getByRole("button", { name: zhTW.PushInvitation.enable }),
      ).toBeVisible();
    }
    await invitation
      .getByRole("button", { name: zhTW.PushInvitation.later })
      .click();
    await expect(invitation).toBeHidden();
    await expect
      .poll(() =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) ?? "{}").dismissed,
          PUSH_INVITATION_KEY,
        ),
      )
      .toBe(true);

    await send("Thanks!");
    await expect(invitation).toBeHidden();
  });
});

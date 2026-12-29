import { randomUUID } from "crypto";
import type { Page } from "@playwright/test";
import { signUp } from "./fixtures/accounts";
import { API_URL, test, expect } from "./fixtures/auth";
import zhTW from "../messages/zh-TW.json";

const copy = zhTW.Comments;
const ITEM_A = "First lamp";
const ITEM_B = "Second chair";
const COMMENT_A = "Is the lamp still working?";
const COMMENT_B = "How tall is the chair?";

test.describe("comments of a post with several items", () => {
  let publicId: string;
  let itemIds: Record<string, number>;

  // A Post with two items, each with one comment
  test.beforeEach(async () => {
    const unique = randomUUID().slice(0, 8);
    const author = await signUp("e2e-comments");
    try {
      const created = await author.api.post(`${API_URL}/api/posts`, {
        data: {
          title: `E2E Comments ${unique}`,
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
          items: [
            { title: ITEM_A, quantity: 1 },
            { title: ITEM_B, quantity: 1 },
          ],
        },
      });
      expect(created.ok(), await created.text()).toBeTruthy();
      ({ public_id: publicId } = (await created.json()).post);

      const detail = await author.api.get(`${API_URL}/api/posts/${publicId}`);
      expect(detail.ok(), await detail.text()).toBeTruthy();
      const { post } = (await detail.json()) as {
        post: { id: number; items: { id: number; title: string }[] };
      };
      itemIds = Object.fromEntries(post.items.map((i) => [i.title, i.id]));
      for (const [item, content] of [
        [ITEM_A, COMMENT_A],
        [ITEM_B, COMMENT_B],
      ]) {
        const res = await author.api.post(`${API_URL}/api/comments`, {
          data: { post_id: post.id, item_id: itemIds[item], content },
        });
        expect(res.status(), await res.text()).toBe(201);
      }
    } finally {
      await author.api.dispose();
    }
  });

  const isCommentsOf = (url: URL, item: string) =>
    url.pathname === "/api/comments" &&
    url.searchParams.get("item_id") === String(itemIds[item]);

  const toggle = (page: Page, item: string) =>
    page
      .locator("#comments > div > div")
      .filter({ hasText: item })
      .getByRole("button", { name: copy.toggle });

  /** Holds requests until `release`, so the order of the responses doesn't depend on timing */
  const hold = () => {
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    return { released, release };
  };

  // Commenting needs the session, which loads after the page
  const openPost = async (page: Page) => {
    const currentUser = page.waitForResponse(
      (res) => res.url().endsWith("/api/currentUser") && res.ok(),
    );
    await page.goto(`/item/${publicId}`, { timeout: 30_000 });
    await currentUser;
  };

  test("a slow response for one item leaves the comments of the next one open", async ({
    page,
  }) => {
    const { released, release } = hold();
    await page.route(
      (url) => isCommentsOf(url, ITEM_A),
      async (route) => {
        await released;
        await route.continue();
      },
    );
    await openPost(page);

    const requestA = page.waitForRequest((req) =>
      isCommentsOf(new URL(req.url()), ITEM_A),
    );
    const responseA = page.waitForResponse((res) =>
      isCommentsOf(new URL(res.url()), ITEM_A),
    );
    await toggle(page, ITEM_A).click();
    await requestA;
    await toggle(page, ITEM_B).click();
    await expect(page.getByText(COMMENT_B)).toBeVisible();

    release();
    const lateResponse = await responseA;
    expect(lateResponse.status()).toBe(200);
    await lateResponse.finished();
    // Let the page handle the late response: a check right away would pass before it does
    await page.waitForTimeout(500);
    await expect(page.getByText(COMMENT_B)).toBeVisible();
    await expect(page.getByText(copy.empty)).toBeHidden();
    await expect(page.getByText(COMMENT_A)).toBeHidden();

    await toggle(page, ITEM_A).click();
    await expect(page.getByText(COMMENT_A)).toBeVisible();
  });

  test("a comment sent just before opening another item is there on return", async ({
    page,
  }) => {
    await openPost(page);
    await toggle(page, ITEM_A).click();
    await expect(page.getByText(COMMENT_A)).toBeVisible();

    // The create request is still running when the other item opens
    const { released, release } = hold();
    await page.route(
      (url) => url.pathname === "/api/comments",
      async (route) => {
        if (route.request().method() === "POST") {
          await released;
        }
        await route.fallback();
      },
    );
    const reply = `I can pick it up ${randomUUID().slice(0, 8)}`;
    const sent = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/comments" &&
        res.request().method() === "POST",
    );
    await page
      .getByPlaceholder(copy.commentOnItem.replace("{title}", ITEM_A))
      .fill(reply);
    await page.getByRole("button", { name: copy.submit, exact: true }).click();
    await toggle(page, ITEM_B).click();
    await expect(page.getByText(COMMENT_B)).toBeVisible();

    release();
    expect((await sent).status()).toBe(201);
    // Let the page refresh the first item: it must not replace the open one's comments
    await page.waitForTimeout(500);
    await expect(page.getByText(COMMENT_B)).toBeVisible();

    await toggle(page, ITEM_A).click();
    await expect(page.getByText(reply)).toBeVisible();
  });
});

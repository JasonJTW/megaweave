import { API_URL, test, expect } from "./fixtures/auth";
import type { PostsResponse } from "../app/types/schema";
import zhTW from "../messages/zh-TW.json";

const copy = zhTW.Tinder;

test("a radius whose first page was already swiped loads the next page", async ({
  page,
  request,
}) => {
  const feed = await request.get(`${API_URL}/api/posts/feed?limit=2`);
  expect(feed.ok(), await feed.text()).toBeTruthy();
  const [swiped, fresh] = ((await feed.json()) as PostsResponse).posts;
  expect(fresh, "the seed has two posts").toBeDefined();

  // Without a radius the feed holds one post; within 30 km a second page follows it
  await page.route(
    (url) =>
      url.pathname === "/api/posts/feed" &&
      url.searchParams.get("mode") === "tinder",
    async (route) => {
      const params = new URL(route.request().url()).searchParams;
      const currentPage = Number(params.get("page"));
      const json: PostsResponse = {
        posts: currentPage === 1 ? [swiped] : [fresh],
        pagination: {
          currentPage,
          totalPages: params.has("radius") ? 2 : 1,
          totalItems: params.has("radius") ? 2 : 1,
          itemsPerPage: 1,
        },
      };
      // The real response keeps the CORS headers
      await route.fulfill({ response: await route.fetch(), json });
    },
  );
  const card = (title: string) => page.getByRole("heading", { name: title });
  const caughtUp = page.getByRole("heading", { name: copy.allCaughtUpTitle });
  const pass = page.getByRole("button", { name: copy.pass, exact: true });

  await page.goto("/tinder");
  await expect(card(swiped.title)).toBeVisible();
  await pass.click();
  await expect(caughtUp).toBeVisible();

  await page
    .getByRole("button", { name: copy.tiers["30"].label, exact: true })
    .click();
  await expect(card(fresh.title)).toBeVisible();
  await expect(card(swiped.title)).toHaveCount(0);
  await expect(caughtUp).toHaveCount(0);

  await pass.click();
  await expect(caughtUp).toBeVisible();
});

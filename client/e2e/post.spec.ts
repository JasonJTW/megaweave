import path from "path";
import type { Page } from "@playwright/test";
import { API_URL, test, expect } from "./fixtures/auth";
import {
  pickPlace,
  STORED_PLACE,
  stubGooglePlaces,
} from "./fixtures/googlePlaces";
import zhTW from "../messages/zh-TW.json";
import en from "../messages/en.json";

const SAMPLE_IMAGE = path.join(__dirname, "fixtures/files/sample.jpg");

// The flow runs once per language, driven by that language's catalog so the spec
// follows the translations instead of restating them. zh-TW is unprefixed (ADR 0002).
const LOCALES = [
  // `heading` restates the form title on purpose: the rest of the spec reads its
  // selectors from the catalog, so one literal per locale is what proves the copy.
  { locale: "zh-TW", home: "/", messages: zhTW, heading: "分享" },
  { locale: "en", home: "/en", messages: en, heading: "Share" },
] as const;

// Seeded reference data the form needs: category id 1 and condition level 2
const CATEGORY_ID = "1";
const CONDITION_LEVEL = "2";

for (const { locale, home, messages, heading } of LOCALES) {
  test.describe(`create post (${locale})`, () => {
    test("shares an item with a photo and opens its detail page", async ({
      page,
      request,
    }, testInfo) => {
      const copy = messages.PostForm;
      // Unique per locale, project and retry so parallel runs never collide
      const title = `E2E ${locale} ${testInfo.project.name} ${Date.now()}`;

      // Clicking before the session is loaded redirects to /signin
      const currentUser = page.waitForResponse(
        (res) => res.url().endsWith("/api/currentUser") && res.ok(),
      );
      await stubGooglePlaces(page);
      await page.goto(home);
      await currentUser;
      await page
        .getByRole("button", { name: messages.HomeFeed.share })
        .filter({ visible: true })
        .first()
        .click();

      expect(copy.titleShare).toBe(heading);
      const form = page.getByRole("dialog", { name: heading });
      await form.locator("#image-upload").setInputFiles(SAMPLE_IMAGE);
      const removeNew = form.getByRole("button", { name: copy.removeImage });
      await expect(removeNew).toBeVisible();
      // toBeVisible accepts opacity 0, which a touch screen could never hover away
      await expect(removeNew).toHaveCSS("opacity", "1");

      await form
        .getByRole("combobox")
        .filter({ hasText: copy.categoryPlaceholder })
        .click();
      await page
        .getByRole("option", { name: messages.Categories[CATEGORY_ID] })
        .click();
      await form
        .getByRole("combobox")
        .filter({ hasText: copy.conditionPlaceholder })
        .click();
      await page
        .getByRole("option", {
          name: messages.Conditions[CONDITION_LEVEL].name,
          exact: false,
        })
        .click();

      await form.getByPlaceholder(copy.titlePlaceholder).fill(title);
      const location = form.getByPlaceholder(copy.locationPlaceholder);
      await location.fill("台北市信義區");
      await form
        .getByPlaceholder(copy.descriptionPlaceholder)
        .fill("Created by Playwright");

      await form.getByRole("button", { name: copy.expiryDate }).click();
      await page.getByRole("button", { name: copy.nextMonth }).click();
      await page.getByRole("gridcell", { name: "15" }).click();
      await page.keyboard.press("Escape");

      // Typed text has no coordinates, so the form asks for a suggestion and sends nothing
      let creates = 0;
      page.on("request", (req) => {
        if (
          req.method() === "POST" &&
          new URL(req.url()).pathname === "/api/posts"
        ) {
          creates += 1;
        }
      });
      const submit = form.getByRole("button", {
        name: copy.submit,
        exact: true,
      });
      await submit.click();
      await expect(page.getByText(copy.locationNotPicked)).toBeVisible();
      expect(creates).toBe(0);
      await pickPlace(location);
      await expect(location).toHaveValue(STORED_PLACE.full_address);

      // The new post's id comes from the create response. The spec opens its detail
      // page directly instead of waiting for it in the feed: the personalized feed
      // only lists posts the worker has already embedded, so finding it there meant
      // reloading and scrolling until indexing caught up, which was slow and flaky.
      const created = page.waitForResponse(
        (res) =>
          res.request().method() === "POST" &&
          new URL(res.url()).pathname === "/api/posts",
      );
      await submit.click();
      const response = await created;
      expect(response.status()).toBe(201);
      const publicId: string = (await response.json()).post.public_id;

      await expect(page.getByText(messages.HomeFeed.postCreated)).toBeVisible();
      await page.goto(`${home === "/" ? "" : home}/item/${publicId}`);
      await expect(page.getByText(title).first()).toBeVisible();
      // Post detail chrome is translated; the title the user typed is not
      await expect(
        page.getByRole("button", {
          name: messages.PostDetail.edit,
          exact: true,
        }),
      ).toBeVisible();

      // The worker moves the photo out of staging asynchronously; under load the queue
      // can take longer than the default 5s
      await expect
        .poll(
          async () => {
            const res = await request.get(`${API_URL}/api/posts/${publicId}`);
            const { post } = await res.json();
            expect(post.full_address).toBe(STORED_PLACE.full_address);
            return post.images.map((image: { s3_key: string }) => image.s3_key);
          },
          { timeout: 20_000 },
        )
        .toEqual([expect.stringMatching(/^posts\/.+\.webp$/)]);

      // The stored photo's remove button shows in the edit form too
      await page.reload();
      await page
        .getByRole("button", { name: messages.PostDetail.edit, exact: true })
        .filter({ visible: true })
        .first()
        .click();
      const removeStored = page
        .getByRole("dialog", { name: copy.titleEdit })
        .getByRole("button", { name: copy.removeImage });
      await expect(removeStored).toBeVisible();
      await expect(removeStored).toHaveCSS("opacity", "1");
    });
  });
}

/** Creates a post through the API, as the signed-in test user. */
async function createPost(page: Page, fields: Record<string, unknown>) {
  const res = await page.request.post(`${API_URL}/api/posts`, {
    data: {
      content: "Created by Playwright",
      type: "share",
      categoryId: 1,
      conditionLevel: 2,
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      ...fields,
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()).post.public_id as string;
}

async function openEditForm(page: Page, publicId: string) {
  await page.goto(`/item/${publicId}`);
  await page
    .getByRole("button", { name: zhTW.PostDetail.edit, exact: true })
    .filter({ visible: true })
    .first()
    .click();
  return page.getByRole("dialog", { name: zhTW.PostForm.titleEdit });
}

test.describe("edit post", () => {
  const copy = zhTW.PostForm;

  test("saves a new title and no tags, and keeps the items' ids and the session", async ({
    page,
  }, testInfo) => {
    const unique = `${testInfo.project.name} ${Date.now()}`;
    // No location and no photo, as a post made in the app: its owner can still edit it
    const publicId = await createPost(page, {
      title: `E2E item ids ${unique}`,
      tags: "wood, chair",
      items: [
        { title: "Chair", quantity: 1 },
        { title: "Desk", quantity: 2 },
      ],
    });
    const readPost = async () => {
      const res = await page.request.get(`${API_URL}/api/posts/${publicId}`);
      return (await res.json()).post;
    };
    const idsOf = (items: { id: number }[]) =>
      items.map(({ id }) => Number(id)).sort((a, b) => a - b);
    const before = idsOf((await readPost()).items);
    expect(before).toHaveLength(2);

    const form = await openEditForm(page, publicId);
    await form
      .getByPlaceholder(copy.titlePlaceholder)
      .fill(`E2E renamed ${unique}`);
    for (const tag of ["wood", "chair"]) {
      await form
        .getByRole("button", { name: copy.removeTag.replace("{tag}", tag) })
        .click();
    }

    let sessionReads = 0;
    page.on("request", (req) => {
      if (new URL(req.url()).pathname === "/api/currentUser") sessionReads += 1;
    });
    const update = page.waitForResponse(
      (res) =>
        res.request().method() === "PUT" &&
        new URL(res.url()).pathname === `/api/posts/${publicId}`,
    );
    await form
      .getByRole("button", { name: copy.submitEdit, exact: true })
      .click();
    const response = await update;
    expect(response.ok(), await response.text()).toBeTruthy();
    const sent = response.request().postDataJSON();
    expect(idsOf(sent.items)).toEqual(before);
    expect(sent.tags).toBe("");

    // The ids matched before the edit too, so check the edit was saved before comparing them
    const saved = await readPost();
    expect(saved.title).toBe(`E2E renamed ${unique}`);
    expect(saved.tags || null).toBeNull();
    expect(idsOf(saved.items)).toEqual(before);

    await expect(page.getByText(`E2E renamed ${unique}`).first()).toBeVisible();
    expect(sessionReads).toBe(0);
  });

  test("shows the stored address and refuses one that was only typed", async ({
    page,
  }, testInfo) => {
    const publicId = await createPost(page, {
      title: `E2E address ${testInfo.project.name} ${Date.now()}`,
      ...STORED_PLACE,
    });
    let updates = 0;
    page.on("request", (req) => {
      if (req.method() === "PUT") updates += 1;
    });

    const form = await openEditForm(page, publicId);
    const location = form.getByPlaceholder(copy.locationPlaceholder);
    await expect(location).toHaveValue(STORED_PLACE.full_address);
    await location.fill("台北車站");
    await form
      .getByRole("button", { name: copy.submitEdit, exact: true })
      .click();

    await expect(page.getByText(copy.locationNotPicked)).toBeVisible();
    expect(updates).toBe(0);
  });
});

test("a deleted post is gone from the feed", async ({ page }, testInfo) => {
  const title = `E2E deleted ${testInfo.project.name} ${Date.now()}`;
  const publicId = await createPost(page, { title });
  // The personalized feed lists a post only once the worker has embedded it, so the spec
  // answers for it: the post is listed until the API says it is gone
  await page.route(
    (url) => url.pathname === "/api/posts/feed",
    async (route) => {
      const res = await page.request.get(`${API_URL}/api/posts/${publicId}`);
      const posts = res.ok() ? [(await res.json()).post] : [];
      const isFirstPage =
        new URL(route.request().url()).searchParams.get("page") === "1";
      await route.fulfill({ json: { posts: isFirstPage ? posts : [] } });
    },
  );
  page.on("dialog", (dialog) => void dialog.accept());

  await page.goto("/");
  await page.getByText(title).first().click();
  await expect(page).toHaveURL((url) => url.pathname === `/item/${publicId}`);
  await page
    .getByRole("button", { name: zhTW.PostDetail.delete, exact: true })
    .filter({ visible: true })
    .first()
    .click();

  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(page.getByText(zhTW.PostDetail.deleted)).toBeVisible();
  await expect(page.getByText(title)).toHaveCount(0);
});

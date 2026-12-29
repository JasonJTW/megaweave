import path from "path";
import type { Browser, Page } from "@playwright/test";
import { signUp, type Account } from "./fixtures/accounts";
import { API_URL } from "./fixtures/auth";
import { expect, prepareContext, test as base } from "./fixtures/base";
import { controlLiveSocket } from "./fixtures/liveSocket";
import zhTW from "../messages/zh-TW.json";

// Conversations, chats and their unread counts while the page stays open. Each test has two
// new accounts, so another test's messages never reach their badges.

/** Sends a message through the API and returns its conversation. */
async function say(from: Account, to: Account, content: string) {
  const res = await from.api.post(`${API_URL}/api/messages`, {
    data: { recipient_public_id: to.publicId, content },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).conversationId as number;
}

/** A page signed in as `account`. */
async function pageOf(browser: Browser, account: Account): Promise<Page> {
  const context = await browser.newContext({
    storageState: await account.api.storageState(),
    ignoreHTTPSErrors: true,
    locale: "zh-TW",
    extraHTTPHeaders: { "Accept-Language": "zh-TW,zh;q=0.9" },
  });
  await prepareContext(context);
  return context.newPage();
}

const test = base.extend<{ reader: Account; writer: Account; page: Page }>({
  reader: async ({}, provide) => {
    const reader = await signUp("e2e-reader");
    await provide(reader);
    await reader.api.dispose();
  },
  writer: async ({}, provide) => {
    const writer = await signUp("e2e-writer");
    await provide(writer);
    await writer.api.dispose();
  },
  // The reader's own page, in place of the default one
  page: async ({ browser, reader }, provide) => {
    const page = await pageOf(browser, reader);
    await provide(page);
    await page.context().close();
  },
});

/** A message in the open chat, not its preview in the conversation list. */
const bubble = (page: Page, text: string) =>
  page.locator("p:not(a p)", { hasText: text });

const conversationPath = (id: number) => `/api/messages/conversations/${id}`;

test("the first message of a new conversation appears in the list and the badge", async ({
  page,
  reader,
  writer,
}) => {
  const socket = await controlLiveSocket(page);
  await page.goto("/messages");
  await expect(page.getByText(zhTW.Chat.noConversations)).toBeVisible();
  await expect.poll(socket.isUp).toBe(true);

  const id = await say(writer, reader, "First hello");

  const row = page.locator(`a[href="/messages/${id}"]`);
  await expect(row).toContainText(writer.name);
  await expect(row).toContainText("First hello");
  await expect(row.getByText("1", { exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("navigation")
      .locator('a[href="/messages"]')
      .filter({ hasText: "1" })
      .first(),
  ).toBeAttached();
});

test("an open chat shows what was sent while the socket was away", async ({
  page,
  reader,
  writer,
}) => {
  const id = await say(writer, reader, "Before the gap");
  const socket = await controlLiveSocket(page);
  await page.goto(`/messages/${id}`);
  await expect(bubble(page, "Before the gap")).toBeVisible();
  await expect.poll(socket.isUp).toBe(true);

  await socket.goOffline();
  await say(writer, reader, "During the gap");
  await page.waitForTimeout(500);
  await expect(bubble(page, "During the gap")).toHaveCount(0);
  socket.goOnline();

  await expect(bubble(page, "During the gap")).toBeVisible({ timeout: 15_000 });
});

test("a read receipt that overtakes the history does not hide the new message", async ({
  page,
  reader,
  writer,
}) => {
  const id = await say(writer, reader, "Old message");
  const row = page.locator(`a[href="/messages/${id}"]`).first();
  const composer = page.getByPlaceholder(zhTW.Chat.placeholder);
  await page.goto("/messages");
  await row.click();
  await expect(bubble(page, "Old message")).toBeVisible();

  // Leave the chat (it stays cached), and get a message there meanwhile
  await page.goBack();
  await expect(composer).toHaveCount(0);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === conversationPath(id),
    async (route) => {
      await released;
      await route.continue();
    },
  );
  const read = page.waitForResponse((res) =>
    res.url().endsWith(`${conversationPath(id)}/read`),
  );
  await say(writer, reader, "New message");
  await expect(row).toContainText("New message");
  await row.click();
  await read;
  await page.waitForTimeout(500); // The receipt comes back over the socket
  release();

  await expect(bubble(page, "New message")).toBeVisible();
});

test("a photo shows while it is sent, and a failed message gives everything back", async ({
  page,
  reader,
  writer,
}) => {
  const id = await say(writer, reader, "Hello");
  let fail = () => {};
  const failed = new Promise<void>((resolve) => (fail = resolve));
  await page.route(
    (url) => url.pathname === "/api/messages",
    async (route) => {
      await failed;
      await route.fulfill({
        status: 500,
        json: { code: "INTERNAL_ERROR", errorMessage: "Internal server error" },
      });
    },
  );
  await page.goto(`/messages/${id}`);
  await expect(bubble(page, "Hello")).toBeVisible();
  const input = page.getByPlaceholder(zhTW.Chat.placeholder);
  await input.fill("Look at this");
  await page
    .locator('form input[type="file"]')
    .setInputFiles(path.join(__dirname, "fixtures/files/sample.jpg"));
  await expect(page.getByAltText(zhTW.Chat.previewAlt)).toBeVisible();

  await input.press("Enter");

  const photo = page.getByAltText(zhTW.Chat.attachmentAlt);
  await expect(photo).toBeVisible();
  await expect
    .poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await expect(input).toHaveValue("");

  fail();
  await expect(input).toHaveValue("Look at this");
  const preview = page.getByAltText(zhTW.Chat.previewAlt);
  await expect(preview).toBeVisible();
  await expect
    .poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await expect(photo).toHaveCount(0);
});

test("a wrongly picked photo can be removed on the full chat page", async ({
  page,
  reader,
  writer,
}) => {
  const id = await say(writer, reader, "Hello");
  await page.goto(`/messages/${id}`);
  await expect(bubble(page, "Hello")).toBeVisible();
  const send = page.getByRole("button", { name: zhTW.Chat.send });
  await expect(send).toBeDisabled();

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: zhTW.Chat.attachImage }).click();
  await (
    await chooser
  ).setFiles(path.join(__dirname, "fixtures/files/sample.jpg"));
  await expect(send).toBeEnabled();

  const remove = page.getByRole("button", { name: zhTW.Chat.removeImage });
  // toBeVisible accepts opacity 0, which a touch screen could never hover away
  await expect(remove).toHaveCSS("opacity", "1");
  await remove.click();
  await expect(page.getByAltText(zhTW.Chat.previewAlt)).toHaveCount(0);
  await expect(send).toBeDisabled();
});

test("the delivery page joins its room again after a reconnect", async ({
  page,
}) => {
  const orderId = "e2e-order";
  await page.route(
    (url) => url.pathname === `/api/lalamove/orders/${orderId}`,
    (route) =>
      route.fulfill({
        json: { orderId, status: "ON_GOING", driver: null, stops: [] },
      }),
  );
  const socket = await controlLiveSocket(page);
  const joins = () =>
    socket.sent.filter((frame) => frame.includes('"join_delivery"')).length;

  await page.goto(`/delivery/${orderId}`);
  await expect.poll(socket.isUp).toBe(true);
  await expect.poll(joins).toBe(1);

  await socket.goOffline();
  socket.goOnline();

  await expect.poll(joins, { timeout: 15_000 }).toBe(2);
});

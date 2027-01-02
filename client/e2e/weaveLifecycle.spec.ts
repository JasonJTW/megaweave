import { randomUUID } from "crypto";
import type { Page } from "@playwright/test";
import { signUp, type Account } from "./fixtures/accounts";
import { test, expect } from "./fixtures/base";
import { API_URL } from "./fixtures/auth";
import { controlLiveSocket } from "./fixtures/liveSocket";
import { pickPlace, stubGooglePlaces } from "./fixtures/googlePlaces";
import zhTW from "../messages/zh-TW.json";

// A personal Weave through the WeavingCard in the chat (GLOSSARY.md「Weave 狀態」):
// the buttons come from the server's `viewer.commands`, and a change made by the other
// party reaches an open card through the one weave_status_updated listener (lib/weave).
const card = zhTW.WeaveCard;

/** The author shares a post; the initiator requests it. Returns the weave and its conversation. */
async function requestedWeave(
  author: Account,
  initiator: Account,
  { withLocation = true, address = "台北市信義區信義路五段7號" } = {},
) {
  const unique = randomUUID().slice(0, 8);
  const title = `E2E Weave ${unique}`;
  const post = await author.api.post(`${API_URL}/api/posts`, {
    data: {
      title,
      content: "Created by Playwright",
      type: "share",
      categoryId: 1,
      conditionLevel: 2,
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      ...(withLocation && {
        // Parallel workers inserting the same place_id race on the locations table
        place_id: `e2e-weave-${unique}`,
        location_name: "Taipei 101",
        full_address: address,
        city: "台北市",
        lat: 25.0339,
        lng: 121.5645,
      }),
    },
  });
  expect(post.ok(), await post.text()).toBeTruthy();
  const { id: postId, public_id: publicId } = (await post.json()).post as {
    id: number;
    public_id: string;
  };

  const request = await initiator.api.post(`${API_URL}/api/weaves`, {
    data: { postId, items: [] },
  });
  expect(request.ok(), await request.text()).toBeTruthy();
  const { weaveId } = (await request.json()) as { weaveId: number };

  const detail = await initiator.api.get(`${API_URL}/api/weaves/${weaveId}`);
  expect(detail.ok(), await detail.text()).toBeTruthy();
  const { conversation_id: conversationId } = (await detail.json()).weave as {
    conversation_id: number;
  };
  return { weaveId, conversationId, postId, publicId, title };
}

/** Signs the browser in as `party` (copies their session cookie). */
async function signInAs(page: Page, party: Account) {
  await page.context().clearCookies();
  await page.context().addCookies((await party.api.storageState()).cookies);
}

/** Opens the chat as `party`. */
async function openChatAs(page: Page, party: Account, conversationId: number) {
  await signInAs(page, party);
  await page.goto(`/messages/${conversationId}`, { timeout: 30_000 });
}

function weaveCard(page: Page, weaveId: number) {
  return page.locator(`#weave-card-${weaveId}`);
}

/** The initiator's card on /user while it has buttons: the innermost box with both. */
function profileCard(page: Page, title: string) {
  const { withdraw, cancel } = card.actions;
  return page
    .locator("div")
    .filter({ has: page.getByText(title, { exact: true }) })
    .filter({
      has: page.getByRole("button", {
        name: new RegExp(`^(${withdraw}|${cancel})$`),
      }),
    })
    .last();
}

test.describe("personal Weave lifecycle in the chat", () => {
  // Shares the auth rate limiter (10/min per IP) with the other specs: run once
  test.skip(
    ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
    "single-project spec",
  );

  let author: Account;
  let initiator: Account;

  test.beforeAll(async () => {
    author = await signUp("e2e-weave-author");
    initiator = await signUp("e2e-weave-initiator");
  });

  test.afterAll(async () => {
    await author?.api.dispose();
    await initiator?.api.dispose();
  });

  test("the author approves, both confirm, and the other party's confirm reaches the open card", async ({
    page,
  }) => {
    const { weaveId, conversationId } = await requestedWeave(author, initiator);
    page.on("dialog", (dialog) => void dialog.accept());

    await openChatAs(page, author, conversationId);
    const authorCard = weaveCard(page, weaveId);
    await expect(authorCard.getByText(card.status.newRequest)).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      authorCard.getByRole("button", { name: card.actions.withdraw }),
    ).toHaveCount(0);
    await authorCard
      .getByRole("button", { name: card.actions.approve })
      .click();
    await expect(page.getByText(card.toast.approved)).toBeVisible();
    await expect(authorCard.getByText(card.status.weaving)).toBeVisible();

    // The initiator confirms receipt elsewhere; the author's open card follows without a reload
    const confirm = await initiator.api.patch(
      `${API_URL}/api/weaves/${weaveId}/status`,
      {
        data: { status: "completed" },
      },
    );
    expect(confirm.ok(), await confirm.text()).toBeTruthy();
    await expect(
      authorCard.getByText(
        card.hint.approved.receiverConfirmedPleaseConfirmHandover.replace(
          "{name}",
          initiator.name,
        ),
      ),
    ).toBeVisible({ timeout: 15_000 });

    await authorCard
      .getByRole("button", { name: card.actions.confirm })
      .click();
    await expect(page.getByText(card.toast.completed)).toBeVisible();
    await expect(authorCard.getByText(card.status.weaved)).toBeVisible();
    await expect(
      authorCard.getByRole("button", { name: card.actions.cancel }),
    ).toHaveCount(0);
  });

  test("the initiator withdraws a request; an approved one can be cancelled", async ({
    page,
  }) => {
    page.on("dialog", (dialog) => void dialog.accept());

    const withdrawn = await requestedWeave(author, initiator);
    await openChatAs(page, initiator, withdrawn.conversationId);
    const requestCard = weaveCard(page, withdrawn.weaveId);
    await expect(requestCard.getByText(card.status.requestSent)).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      requestCard.getByRole("button", { name: card.actions.approve }),
    ).toHaveCount(0);
    await requestCard
      .getByRole("button", { name: card.actions.withdraw })
      .click();
    await expect(page.getByText(card.toast.withdrawn)).toBeVisible();
    await expect(requestCard.getByText(card.status.withdrawn)).toBeVisible();

    const cancelled = await requestedWeave(author, initiator);
    const approve = await author.api.patch(
      `${API_URL}/api/weaves/${cancelled.weaveId}/status`,
      {
        data: { status: "approved" },
      },
    );
    expect(approve.ok(), await approve.text()).toBeTruthy();
    await openChatAs(page, initiator, cancelled.conversationId);
    const approvedCard = weaveCard(page, cancelled.weaveId);
    await approvedCard
      .getByRole("button", { name: card.actions.cancel })
      .click();
    await expect(page.getByText(card.toast.cancelled)).toBeVisible();
    await expect(approvedCard.getByText(card.status.cancelled)).toBeVisible();
  });

  test("the profile's card shows a change made after the chat was closed", async ({
    page,
  }) => {
    const { weaveId, conversationId, title } = await requestedWeave(
      author,
      initiator,
    );
    const socket = await controlLiveSocket(page);
    await openChatAs(page, initiator, conversationId);
    await expect(
      weaveCard(page, weaveId).getByText(card.status.requestSent),
    ).toBeVisible({ timeout: 15_000 });
    await expect.poll(socket.isUp).toBe(true);

    // Links keep the page, and with it the cached Weave; a page.goto would drop it
    await page
      .getByRole("navigation")
      .locator('a[href="/messages"]')
      .filter({ visible: true })
      .click();
    await expect(weaveCard(page, weaveId)).toHaveCount(0);

    const approve = await author.api.patch(
      `${API_URL}/api/weaves/${weaveId}/status`,
      { data: { status: "approved" } },
    );
    expect(approve.ok(), await approve.text()).toBeTruthy();
    // The event has to arrive while no card shows the Weave
    await expect
      .poll(() =>
        socket.received.some(
          (frame) =>
            frame.includes("weave_status_updated") &&
            frame.includes(`"weaveId":${weaveId},`),
        ),
      )
      .toBe(true);

    await page.getByRole("button", { name: zhTW.Navbar.accountMenu }).click();
    await page
      .getByRole("dialog", { name: zhTW.Navbar.accountMenu })
      .getByRole("link", { name: zhTW.Navbar.profile })
      .click();
    const listed = profileCard(page, title);
    await expect(
      listed.getByText(card.status.weaving, { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      listed.getByRole("button", { name: card.actions.cancel }),
    ).toBeVisible();
    await expect(
      listed.getByRole("button", { name: card.actions.withdraw }),
    ).toHaveCount(0);
  });

  test("the profile's card makes no request for a Weave the list brought", async ({
    page,
  }) => {
    const { weaveId, title } = await requestedWeave(author, initiator);
    const requests: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname === `/api/weaves/${weaveId}`) requests.push(pathname);
    });
    await signInAs(page, initiator);
    await page.goto("/user", { timeout: 30_000 });
    await expect(
      profileCard(page, title).getByText(card.status.requestSent),
    ).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(500); // A request on mount would go out by now
    expect(requests).toEqual([]);
  });

  test("a delivery for a post without a location is quoted from a picked pickup", async ({
    page,
  }) => {
    const { quotation: panel } = zhTW.Lalamove;
    const { weaveId, conversationId } = await requestedWeave(
      author,
      initiator,
      {
        withLocation: false,
      },
    );
    const approve = await author.api.patch(
      `${API_URL}/api/weaves/${weaveId}/status`,
      { data: { status: "approved" } },
    );
    expect(approve.ok(), await approve.text()).toBeTruthy();

    let stops: { address: string }[] = [];
    await stubGooglePlaces(page);
    await page.route("**/api/lalamove/quotation", async (route) => {
      ({ stops } = route.request().postDataJSON());
      await route.fulfill({
        json: {
          success: true,
          quotations: [
            {
              quotationId: "Q1",
              serviceType: "MOTORCYCLE",
              expiresAt: new Date(Date.now() + 300_000).toISOString(),
              priceBreakdown: { total: "120", currency: "TWD" },
              distance: { value: "5000", unit: "m" },
              stops,
            },
          ],
        },
      });
    });
    await openChatAs(page, initiator, conversationId);
    await page
      .getByRole("button", { name: panel.expand })
      .click({ timeout: 15_000 });

    // Pressed with Enter: the panel is still growing, so a click can miss
    const calculate = page.getByRole("button", { name: panel.calcButton });
    await pickPlace(page.getByPlaceholder(panel.placeholderDestination), {
      formatted_address: "台北市大安區B路2號",
    });
    await expect(calculate).toBeEnabled();
    await calculate.press("Enter");
    await expect(page.getByText(panel.pickPlaceError)).toBeVisible();

    await pickPlace(page.getByLabel(panel.pickupOrigin), {
      formatted_address: "台北市中正區A路1號",
    });
    await expect(page.getByText(panel.pickPlaceError)).toBeHidden();
    await expect(calculate).toBeEnabled();
    await calculate.press("Enter");

    await expect(
      page.getByRole("button", {
        name: panel.bookLalamove.replace("{total}", "120"),
      }),
    ).toBeVisible();
    expect(stops.map(({ address }) => address)).toEqual([
      "台北市中正區A路1號",
      "台北市大安區B路2號",
    ]);
  });

  test("a delivery booked in a chat is for the card's post, not for the one the chat was opened from", async ({
    page,
  }) => {
    const { quotation: panel, order } = zhTW.Lalamove;
    const booked = await requestedWeave(author, initiator, {
      address: "台北市中正區A路1號",
    });
    const openedFrom = await requestedWeave(author, initiator);
    expect(openedFrom.conversationId).toBe(booked.conversationId);
    const approve = await author.api.patch(
      `${API_URL}/api/weaves/${booked.weaveId}/status`,
      { data: { status: "approved" } },
    );
    expect(approve.ok(), await approve.text()).toBeTruthy();

    let stops: { address: string }[] = [];
    let checkout: { postId: number; weaveId: number } | undefined;
    await stubGooglePlaces(page);
    await page.route("**/api/lalamove/quotation", async (route) => {
      ({ stops } = route.request().postDataJSON());
      await route.fulfill({
        json: {
          success: true,
          quotations: [
            {
              quotationId: "Q1",
              serviceType: "MOTORCYCLE",
              expiresAt: new Date(Date.now() + 300_000).toISOString(),
              priceBreakdown: { total: "120", currency: "TWD" },
              distance: { value: "5000", unit: "m" },
              stops,
            },
          ],
        },
      });
    });
    await page.route("**/api/payments/checkout", async (route) => {
      checkout = route.request().postDataJSON();
      await route.fulfill({
        status: 400,
        json: { code: "INVALID_REQUEST", errorMessage: "stubbed" },
      });
    });

    await signInAs(page, initiator);
    await page.goto(`/item/${openedFrom.publicId}`, { timeout: 30_000 });
    await page
      .getByRole("button", { name: zhTW.Comments.messageAboutItem })
      .filter({ visible: true })
      .first()
      .click();
    // The post page has a panel of its own; this one is next to the card in the chat
    const chatCard = weaveCard(page, booked.weaveId);
    await chatCard
      .getByRole("button", { name: panel.expand })
      .click({ timeout: 15_000 });
    await pickPlace(chatCard.getByPlaceholder(panel.placeholderDestination), {
      formatted_address: "台北市大安區B路2號",
    });
    const calculate = chatCard.getByRole("button", { name: panel.calcButton });
    await expect(calculate).toBeEnabled();
    await calculate.press("Enter");
    await chatCard
      .getByRole("button", {
        name: panel.bookLalamove.replace("{total}", "120"),
      })
      .press("Enter");
    await page
      .getByRole("dialog")
      .getByRole("button", {
        name: order.paySecurely.replace("{total}", "120"),
      })
      .click();

    await expect
      .poll(() => checkout)
      .toMatchObject({ postId: booked.postId, weaveId: booked.weaveId });
    expect(stops.map(({ address }) => address)).toEqual([
      "台北市中正區A路1號",
      "台北市大安區B路2號",
    ]);
  });
});

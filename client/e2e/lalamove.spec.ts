import { randomUUID } from "crypto";
import type { Page, Route } from "@playwright/test";
import zhTW from "../messages/zh-TW.json";
import { API_URL, test, expect } from "./fixtures/auth";
import { pickPlace, stubGooglePlaces } from "./fixtures/googlePlaces";

test.describe("Lalamove delivery quote", () => {
  let publicId: string;
  let authorId: number;
  let isWish: boolean;

  async function createPost(page: Page, type: "share" | "wish" = "share") {
    const unique = randomUUID().slice(0, 8);
    const res = await page.request.post(`${API_URL}/api/posts`, {
      data: {
        title: `E2E Lalamove ${unique}`,
        content: "Created by Playwright",
        type,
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
    ({ public_id: publicId, user_id: authorId } = (await res.json()).post);
    isWish = type === "wish";
  }

  test.beforeEach(({ page }) => createPost(page));

  test("shows the quote panel in Chinese on the unprefixed post page", async ({
    page,
  }) => {
    await page.goto(`/item/${publicId}`);
    await expect(page.getByText("Lalamove 即時運費試算")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("button", { name: "展開試算" })).toBeVisible();
  });

  test("shows the quote panel in English on the /en post page", async ({
    page,
  }) => {
    await page.goto(`/en/item/${publicId}`);
    await expect(page.getByText("Lalamove Instant Delivery Quote")).toBeVisible(
      { timeout: 20_000 },
    );
    await expect(page.getByRole("button", { name: "Get Quote" })).toBeVisible();
  });

  test.describe("a quote belongs to the addresses it was made for", () => {
    const { quotation: panel, order, summary } = zhTW.Lalamove;
    const A = {
      formatted_address: "台北市中正區A路1號",
      lat: 25.04,
      lng: 121.51,
    };
    const B = {
      formatted_address: "台北市大安區B路2號",
      lat: 25.02,
      lng: 121.54,
    };

    type Stop = { address: string; coordinates: { lat: string; lng: string } };
    /** Who has an approved Weave on the post. */
    let receivers: string[];
    /** The vehicles that Lalamove quotes. */
    let answered: string[];
    let quoted: string[];
    let quotedRoute: string[];
    let checkouts: {
      quotationId: string;
      weaveId: number;
      senderName: string;
      recipientName: string;
    }[];
    /** Holds the answers back until called. */
    let release: (() => void) | undefined;

    async function answerQuote(route: Route) {
      const { stops } = route.request().postDataJSON() as { stops: Stop[] };
      const id = `Q${quoted.push(stops[1].address)}`;
      quotedRoute = stops.map(({ address }) => address);
      if (release) {
        await new Promise<void>((resolve) => (release = resolve));
      }
      await route.fulfill({
        json: {
          success: true,
          quotations: answered.map((serviceType, i) => ({
            quotationId: i ? `${id}-${serviceType}` : id,
            serviceType,
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
            priceBreakdown: { total: "120", currency: "TWD" },
            distance: { value: "5000", unit: "m" },
            stops,
          })),
        },
      });
    }

    const destination = (page: Page) =>
      page.getByPlaceholder(panel.placeholderDestination);
    // Pressed with Enter: the panel is still growing, so a click can start on one element and
    // end on another
    const calculate = (page: Page) =>
      page.getByRole("button", { name: panel.calcButton });
    const book = (page: Page) =>
      page.getByRole("button", {
        name: panel.bookLalamove.replace("{total}", "120"),
      });
    const dialog = (page: Page) => page.getByRole("dialog");

    async function pressCalculate(page: Page) {
      // `press` does not wait for a disabled button
      await expect(calculate(page)).toBeEnabled();
      await calculate(page).press("Enter");
    }

    async function editDropoff(page: Page) {
      await dialog(page)
        .getByRole("button", { name: order.editAddress })
        .last()
        .click();
      return dialog(page).getByPlaceholder(order.dropoffAddressPlaceholder);
    }

    test.beforeEach(async ({ page }) => {
      receivers = ["Receiver Bob"];
      answered = ["MOTORCYCLE"];
      quoted = [];
      checkouts = [];
      release = undefined;
      await stubGooglePlaces(page);
      await page.route("**/api/lalamove/quotation", answerQuote);
      await page.route("**/api/weaves?postId=*", async (route) => {
        const postId = Number(
          new URL(route.request().url()).searchParams.get("postId"),
        );
        await route.fulfill({
          json: {
            weaves: receivers.map((receiver_name, i) => ({
              id: i + 1,
              status: receiver_name ? "approved" : "cancelled",
              post_id: postId,
              giver_name: "Giver Ann",
              receiver_id: isWish ? authorId : authorId + 1,
              receiver_name,
              created_at: "2026-12-30T04:00:00.000Z",
            })),
          },
        });
      });
      await page.route("**/api/payments/checkout", async (route) => {
        checkouts.push(route.request().postDataJSON());
        await route.fulfill({
          status: 400,
          json: { code: "INVALID_REQUEST", errorMessage: "stop here" },
        });
      });
      await openPanel(page);
    });

    async function openPanel(page: Page, query = "") {
      // The post page loads again once it knows the user, which closes the panel
      const loadedForUser = page.waitForResponse("**/api/posts/*/like");
      await page.goto(`/item/${publicId}${query}`);
      await loadedForUser;
      await page
        .getByRole("button", { name: panel.expand })
        .click({ timeout: 20_000 });
    }

    async function quoteA(page: Page) {
      await pickPlace(destination(page), A);
      await pressCalculate(page);
      await expect(book(page)).toBeVisible();
    }

    test("a vehicle that was not quoted is unavailable and never booked as another one", async ({
      page,
    }) => {
      const { vehicles } = zhTW.Lalamove;
      const capacityOf = (vehicle: "TRUCK349" | "MOTORCYCLE") =>
        page.getByText(
          panel.capacityLimit
            .split("{size}")[0]
            .replace("{vehicle}", vehicles[vehicle].name),
        );
      const bigTruck = page.getByRole("button", {
        name: vehicles.TRUCK349.name,
      });
      await bigTruck.press("Enter");
      await expect(capacityOf("TRUCK349")).toBeVisible();

      await quoteA(page);

      await expect(
        page.getByText(
          panel.vehicleReplaced
            .replace("{vehicle}", vehicles.TRUCK349.name)
            .replace("{other}", vehicles.MOTORCYCLE.name),
        ),
      ).toBeVisible();
      await expect(capacityOf("MOTORCYCLE")).toBeVisible();
      await expect(capacityOf("TRUCK349")).toBeHidden();
      await expect(bigTruck).toBeDisabled();
      await expect(bigTruck).toContainText(panel.vehicleUnavailable);

      await book(page).press("Enter");
      const inOrder = dialog(page).getByRole("button", {
        name: vehicles.TRUCK349.name,
      });
      await expect(inOrder).toBeDisabled();
      await expect(inOrder).toContainText(panel.vehicleUnavailable);
    });

    test("the vehicle can't change while its quote is on the way", async ({
      page,
    }) => {
      const van = page.getByRole("button", {
        name: zhTW.Lalamove.vehicles.VAN.name,
      });
      await pickPlace(destination(page), A);
      await expect(calculate(page)).toBeEnabled();
      let fail = () => {};
      await page.route("**/api/lalamove/quotation", async (route) => {
        await new Promise<void>((resolve) => (fail = resolve));
        await route.fulfill({
          status: 502,
          json: { code: "DELIVERY_PROVIDER_ERROR", errorMessage: "down" },
        });
      });

      const asked = page.waitForRequest("**/api/lalamove/quotation");
      await van.press("Enter");
      await asked;
      await expect(van).toBeDisabled();
      await expect(book(page)).toBeHidden();

      fail();
      await expect(van).toBeEnabled();
      await expect(book(page)).toBeHidden();
      await expect(calculate(page)).toBeVisible();
    });

    test("a Wish is delivered to the post's address, from the Giver to the Receiver", async ({
      page,
    }) => {
      const postAddress = "台北市信義區信義路五段7號";
      await createPost(page, "wish");
      await openPanel(page);

      await pickPlace(page.getByLabel(panel.pickupAddress), A);
      await pressCalculate(page);
      await book(page).press("Enter");

      expect(quotedRoute).toEqual([A.formatted_address, postAddress]);
      await expect(dialog(page).getByText(postAddress)).toHaveCount(2);

      // A change in the order form lands on the same ends in the panel
      await dialog(page)
        .getByRole("button", { name: order.editAddress })
        .first()
        .click();
      const pickup = dialog(page).getByPlaceholder(
        order.pickupAddressPlaceholder,
      );
      await pickPlace(pickup, B);
      await expect(pickup).toHaveValue(B.formatted_address);
      await dialog(page)
        .getByRole("button", { name: order.saveAndRecalculate })
        .click();
      await expect(dialog(page).getByText(B.formatted_address)).toHaveCount(2);
      expect(quotedRoute).toEqual([B.formatted_address, postAddress]);

      await dialog(page)
        .getByRole("button", {
          name: order.paySecurely.replace("{total}", "120"),
        })
        .click();
      await expect
        .poll(() => checkouts)
        .toMatchObject([
          {
            weaveId: 1,
            senderName: "Giver Ann",
            recipientName: "Receiver Bob",
          },
        ]);
      await dialog(page)
        .getByRole("button", { name: order.cancel, exact: true })
        .click();
      await expect(page.getByLabel(panel.pickupAddress)).toHaveValue(
        B.formatted_address,
      );
    });

    /** Makes the page ask for the Weaves again, until `done` holds. */
    const reloadWeaves = (page: Page, done: () => Promise<void>) =>
      expect(async () => {
        // SWR asks when the network is back, but not twice in two seconds
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await done();
      }).toPass({ timeout: 15_000 });
    /** Makes the page ask for the Weaves again, and waits until it has the answer. */
    const getWeavesAgain = async (page: Page) => {
      const answer = page.waitForResponse("**/api/weaves?postId=*");
      await reloadWeaves(page, async () => {
        await Promise.race([
          answer,
          new Promise((_, reject) => setTimeout(reject, 500)),
        ]);
      });
      await (await answer).finished();
    };

    const payFor = (page: Page) =>
      dialog(page)
        .getByRole("button", {
          name: order.paySecurely.replace("{total}", "120"),
        })
        .click();

    test("with several Weaves on the post the user says which one is delivered", async ({
      page,
    }) => {
      receivers = ["Receiver Bob", "Receiver Cat"];
      await openPanel(page);
      const choice = page.getByLabel(order.weave);
      await expect(page.getByText(order.weaveRequired)).toBeVisible();
      await expect(destination(page)).toHaveCount(0);
      await expect(calculate(page)).toHaveCount(0);

      // Nothing entered for one Weave is left for another
      await choice.selectOption("1");
      await quoteA(page);
      await book(page).press("Enter");
      await dialog(page)
        .getByPlaceholder(order.recipientPhonePlaceholder)
        .fill("0911111111");
      await dialog(page)
        .getByRole("button", { name: order.cancel, exact: true })
        .click();
      await choice.selectOption("2");
      await expect(destination(page)).toHaveValue("");
      await expect(book(page)).toBeHidden();

      await pickPlace(destination(page), B);
      await pressCalculate(page);
      await book(page).press("Enter");
      await expect(
        dialog(page).getByPlaceholder(order.recipientPhonePlaceholder),
      ).not.toHaveValue("0911111111");
      await payFor(page);
      await expect
        .poll(() => checkouts)
        .toMatchObject([{ weaveId: 2, recipientName: "Receiver Cat" }]);
    });

    test("a Weave still to be chosen is not chosen by the other one ending", async ({
      page,
    }) => {
      receivers = ["Receiver Bob", "Receiver Cat"];
      await openPanel(page);

      receivers = ["", "Receiver Cat"];
      await reloadWeaves(page, () =>
        expect(page.getByLabel(order.weave).getByRole("option")).toHaveCount(
          2,
          { timeout: 500 },
        ),
      );

      await expect(page.getByText(order.weaveRequired)).toBeVisible();
      await expect(destination(page)).toHaveCount(0);
    });

    test("the Weave that the page was opened for is not swapped for another one", async ({
      page,
    }) => {
      receivers = ["", "Receiver Cat"];
      await openPanel(page, "?weaveId=1");
      await expect(page.getByLabel(order.weave)).toHaveValue("");

      receivers = ["Receiver Bob", "Receiver Cat"];
      await openPanel(page, "?weaveId=2");
      await expect(page.getByLabel(order.weave)).toHaveValue("2");
    });

    for (const query of ["", "?weaveId=1"]) {
      test(`nothing entered before there was a Weave is left for it (${query || "no Weave named"})`, async ({
        page,
      }) => {
        receivers = [];
        await openPanel(page, query);
        await pickPlace(destination(page), A);
        await pressCalculate(page);
        await expect(
          page.getByRole("button", { name: panel.weaveThis }),
        ).toBeVisible();

        receivers = ["Receiver Cat"];
        await getWeavesAgain(page);
        await expect(destination(page)).toHaveValue("");
        await expect(book(page)).toBeHidden();

        await quoteA(page);
        await book(page).press("Enter");
        await payFor(page);
        await expect
          .poll(() => checkouts)
          .toMatchObject([{ weaveId: 1, recipientName: "Receiver Cat" }]);
      });
    }

    test("no address is asked for until the Weaves are known", async ({
      page,
    }) => {
      let answer: (() => void) | undefined;
      await page.route("**/api/weaves?postId=*", async (route) => {
        await new Promise<void>((resolve) => (answer = resolve));
        await route.fallback();
      });
      await openPanel(page);
      await expect.poll(() => answer).toBeDefined();
      await expect(
        page.getByRole("button", { name: panel.collapse, exact: true }),
      ).toBeVisible();
      await expect(destination(page)).toHaveCount(0);

      answer!();
      await expect(destination(page)).toBeVisible();
    });

    test("a Weave taken because it was the only one is asked for when there are more", async ({
      page,
    }) => {
      await quoteA(page);

      receivers = ["Receiver Bob", "Receiver Cat"];
      await reloadWeaves(page, () =>
        expect(page.getByLabel(order.weave)).toHaveValue("", { timeout: 500 }),
      );

      await expect(page.getByText(order.weaveRequired)).toBeVisible();
      await expect(book(page)).toHaveCount(0);

      // Nor does the closed panel offer the old quote
      await page
        .getByRole("button", { name: panel.collapse, exact: true })
        .click();
      await expect(page.getByText("NT$ 120")).toHaveCount(0);

      await page.getByRole("button", { name: panel.expand }).click();
      await page.getByLabel(order.weave).selectOption("2");
      await expect(destination(page)).toHaveValue("");
    });

    for (const [name, after] of [
      ["another one is approved", ["Receiver Bob", "Receiver Cat"]],
      ["its Weave ended", ["", "Receiver Cat"]],
    ] as const) {
      test(`a checkout on its way can't be left, and is paid also when ${name}`, async ({
        page,
      }) => {
        let answer: (() => void) | undefined;
        await page.route("**/api/payments/checkout", async (route) => {
          await new Promise<void>((resolve) => (answer = resolve));
          await route.fulfill({
            json: {
              success: true,
              session: {
                formData: { MerchantTradeNo: "MW1" },
                htmlForm: '<form method="get" action="/about"></form>',
              },
            },
          });
        });
        await quoteA(page);
        await book(page).press("Enter");
        await payFor(page);
        await expect.poll(() => answer).toBeDefined();

        await page.keyboard.press("Escape");
        receivers = [...after];
        await getWeavesAgain(page);
        await expect(dialog(page)).toBeVisible();

        answer!();
        await page.waitForURL("**/about*");
      });
    }

    test("a booking stays with its Weave when that ended, and another one is asked for after it", async ({
      page,
    }) => {
      await quoteA(page);
      await book(page).press("Enter");
      await expect(dialog(page)).toBeVisible();

      // Bob's Weave ends and Cat's is approved
      receivers = ["", "Receiver Cat"];
      await getWeavesAgain(page);
      await payFor(page);
      await expect
        .poll(() => checkouts)
        .toMatchObject([{ weaveId: 1, recipientName: "Receiver Bob" }]);

      await dialog(page)
        .getByRole("button", { name: order.cancel, exact: true })
        .click();
      await expect(page.getByLabel(order.weave)).toHaveValue("");
      await page.getByLabel(order.weave).selectOption("2");
      await expect(destination(page)).toHaveValue("");
      await expect(dialog(page)).toBeHidden();
    });

    test("a late answer for one Weave does not reach another one", async ({
      page,
    }) => {
      receivers = ["Receiver Bob", "Receiver Cat"];
      await openPanel(page);
      const choice = page.getByLabel(order.weave);
      await choice.selectOption("1");
      await quoteA(page);
      await book(page).press("Enter");
      release = () => {};
      await dialog(page)
        .getByRole("button", { name: zhTW.Lalamove.recalculate, exact: true })
        .press("Enter");
      await expect.poll(() => quoted).toHaveLength(2);

      // The form is closed while it is still waiting for its quotes
      await dialog(page)
        .getByRole("button", { name: order.cancel, exact: true })
        .click();
      await choice.selectOption("2");
      const late = page.waitForResponse("**/api/lalamove/quotation");
      release();
      await (await late).finished();

      await expect(calculate(page)).toBeVisible();
      await expect(destination(page)).toHaveValue("");
      await expect(book(page)).toBeHidden();
    });

    test("a vehicle that failed once can be quoted again", async ({ page }) => {
      const van = page.getByRole("button", {
        name: zhTW.Lalamove.vehicles.VAN.name,
      });
      await quoteA(page);
      await expect(van).toBeDisabled();

      answered = ["MOTORCYCLE", "VAN"];
      await page
        .getByRole("button", { name: zhTW.Lalamove.recalculate, exact: true })
        .press("Enter");

      await expect(van).toBeEnabled();
      await expect(book(page)).toBeVisible();
    });

    test("another destination drops the quote", async ({ page }) => {
      await quoteA(page);

      await pickPlace(destination(page), B);

      await expect(book(page)).toBeHidden();
      await expect(calculate(page)).toBeVisible();
    });

    test("booking a quote as it is dropped does not block the next one", async ({
      page,
    }) => {
      await quoteA(page);
      const staleBook = await book(page).elementHandle();

      await pickPlace(destination(page), B);
      await expect(calculate(page)).toBeVisible();
      await staleBook!.evaluate((button: HTMLElement) => button.click());

      await pressCalculate(page);
      await expect(book(page)).toBeVisible();
      await expect(dialog(page)).toBeHidden();
      await book(page).press("Enter");
      await expect(dialog(page).getByText(B.formatted_address)).toHaveCount(2);
      await dialog(page)
        .getByRole("button", {
          name: order.paySecurely.replace("{total}", "120"),
        })
        .click();
      await expect
        .poll(() => checkouts.map(({ quotationId }) => quotationId))
        .toEqual(["Q2"]);
    });

    test("a late answer for the previous destination is not shown", async ({
      page,
    }) => {
      release = () => {};
      await pickPlace(destination(page), A);
      await pressCalculate(page);
      await expect.poll(() => quoted).toHaveLength(1);

      await pickPlace(destination(page), B);
      const answered = page.waitForResponse("**/api/lalamove/quotation");
      release();
      await (await answered).finished();

      await expect(calculate(page)).toBeEnabled();
      await expect(book(page)).toBeHidden();
    });

    for (const [name, pickFirst] of [
      ["typed after picking", true],
      ["only typed", false],
    ] as const) {
      test(`an address that was ${name} is not quoted`, async ({ page }) => {
        if (pickFirst) await pickPlace(destination(page), A);

        await destination(page).fill("台北市某處3號");
        await pressCalculate(page);

        await expect(page.getByText(panel.pickPlaceError)).toBeVisible();
        expect(quoted).toEqual([]);
      });
    }

    test("suggestions work once Google's script arrives after the panel opened", async ({
      page,
    }) => {
      await page
        .getByRole("button", { name: panel.collapse, exact: true })
        .click();
      await expect(destination(page)).toHaveCount(0);
      await page.evaluate(() => {
        const late = window as unknown as Record<string, unknown>;
        late.lateGoogle = late.google;
        delete late.google;
      });
      await page.getByRole("button", { name: panel.expand }).click();
      await pickPlace(destination(page), A);
      await expect(destination(page)).toHaveValue("");

      await page.evaluate(() => {
        const late = window as unknown as Record<string, unknown>;
        late.google = late.lateGoogle;
      });

      await expect(async () => {
        await pickPlace(destination(page), A);
        await expect(destination(page)).toHaveValue(A.formatted_address, {
          timeout: 200,
        });
      }).toPass();
    });

    test("a location found late does not replace a newer destination", async ({
      page,
    }) => {
      await page.evaluate(() => {
        Object.defineProperty(navigator, "geolocation", {
          configurable: true,
          value: {
            getCurrentPosition: (found: PositionCallback) =>
              Object.assign(window, { found }),
          },
        });
      });
      await page
        .getByRole("button", { name: panel.useCurrentLocation })
        .click();
      await pickPlace(destination(page), B);

      await page.evaluate(() =>
        (window as unknown as { found: PositionCallback }).found({
          coords: { latitude: 25.1, longitude: 121.6 },
        } as GeolocationPosition),
      );

      await expect(
        page.getByRole("button", { name: panel.useCurrentLocation }),
      ).toBeEnabled();
      await expect(destination(page)).toHaveValue(B.formatted_address);
    });

    test("a location found while booking does not replace the booked destination", async ({
      page,
    }) => {
      await page.evaluate(() => {
        Object.defineProperty(navigator, "geolocation", {
          configurable: true,
          value: {
            getCurrentPosition: (found: PositionCallback) =>
              Object.assign(window, { found }),
          },
        });
      });
      await quoteA(page);
      await page
        .getByRole("button", { name: panel.useCurrentLocation })
        .click();
      await book(page).press("Enter");
      await expect(dialog(page)).toBeVisible();

      await page.evaluate(() =>
        (window as unknown as { found: PositionCallback }).found({
          coords: { latitude: 25.1, longitude: 121.6 },
        } as GeolocationPosition),
      );
      await dialog(page)
        .getByRole("button", { name: order.cancel, exact: true })
        .click();

      await expect(destination(page)).toHaveValue(A.formatted_address);
      await expect(book(page)).toBeVisible();
    });

    test("cancelling an address edit brings the quoted address back", async ({
      page,
    }) => {
      await quoteA(page);
      await book(page).press("Enter");

      await pickPlace(await editDropoff(page), B);
      await dialog(page)
        .getByRole("button", { name: order.cancelEdit })
        .click();

      await expect(dialog(page).getByText(A.formatted_address)).toHaveCount(2);
      await expect(dialog(page).getByText(B.formatted_address)).toHaveCount(0);
      await dialog(page)
        .getByRole("button", {
          name: order.paySecurely.replace("{total}", "120"),
        })
        .click();
      await expect
        .poll(() => checkouts.map(({ quotationId }) => quotationId))
        .toEqual(["Q1"]);
    });

    test("recalculating in the order form keeps address and quote together", async ({
      page,
    }) => {
      await quoteA(page);
      await book(page).press("Enter");

      const dropoff = await editDropoff(page);
      const save = dialog(page).getByRole("button", {
        name: order.saveAndRecalculate,
      });
      await dropoff.fill("台北市某處3號");
      await save.click();
      await expect(dialog(page).getByText(panel.pickPlaceError)).toBeVisible();
      await pickPlace(dropoff, B);
      await expect(dropoff).toHaveValue(B.formatted_address);
      await save.click();
      await expect(dialog(page).getByText(summary.dropoff)).toBeVisible();
      await expect(dialog(page).getByText(B.formatted_address)).toHaveCount(2);
      await dialog(page)
        .getByRole("button", { name: order.cancel, exact: true })
        .click();

      await expect(destination(page)).toHaveValue(B.formatted_address);
      await book(page).press("Enter");
      await expect(dialog(page).getByText(B.formatted_address)).toHaveCount(2);
      expect(quoted).toEqual([A.formatted_address, B.formatted_address]);
    });
  });
});

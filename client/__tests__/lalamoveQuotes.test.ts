import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "@/lib/apiError";
import {
  deliveryEnds,
  goesToPost,
  hasQuoteExpired,
  inPostOrder,
  pickQuote,
  requestQuotes,
  type QuotationItem,
} from "@/lib/lalamoveQuotes";

const quote = (serviceType: string, total: string): QuotationItem => ({
  quotationId: `q-${serviceType}`,
  serviceType,
  expiresAt: "2027-01-01T00:05:00.000Z",
  priceBreakdown: { total, currency: "TWD" },
  distance: { value: "5000", unit: "m" },
});

const PICKUP = { lat: 25.0339, lng: 121.5645, address: "信義路五段7號" };
const DROPOFF = { lat: 24.9924, lng: 121.5203, address: "大智街1號" };

const realFetch = globalThis.fetch;
let requests: { url: string; body: unknown }[] = [];
let response: unknown;

beforeEach(() => {
  requests = [];
  response = { success: true, quotations: [quote("MOTORCYCLE", "90")] };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, body: JSON.parse(init.body as string) });
    return Response.json(response);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("deliveryEnds", () => {
  const ann = { id: 1, name: "ann" };
  const bob = { id: 2, name: "bob" };
  const atPost = { address: "post" };
  const entered = { address: "entered" };

  // The author is ann: she gives on a Share and receives on a Wish (ADR 0001)
  for (const [type, giver, receiver, stops] of [
    ["share", ann, bob, { pickup: atPost, dropoff: entered }],
    ["wish", bob, ann, { pickup: entered, dropoff: atPost }],
  ] as const) {
    for (const booker of ["giver", "receiver"] as const) {
      it(`goes from the Giver to the Receiver on a ${type} the ${booker} books`, () => {
        const weave = {
          giver_name: giver.name,
          receiver_id: receiver.id,
          receiver_name: receiver.name,
          viewer: { role: booker },
        };

        const toPost = goesToPost({ type, user_id: ann.id }, weave);
        assert.deepEqual(deliveryEnds(toPost, weave, atPost, entered), {
          ...stops,
          senderName: giver.name,
          recipientName: receiver.name,
        });
      });
    }

    it(`tells the post's end of a ${type} from the pickup and drop-off again`, () => {
      assert.deepEqual(
        inPostOrder(type === "wish", [stops.pickup, stops.dropoff]),
        [atPost, entered],
      );
    });

    it(`keeps the direction of a Weave made on a ${type} whose type was edited`, () => {
      const edited = type === "share" ? "wish" : "share";
      assert.equal(
        goesToPost(
          { type: edited, user_id: ann.id },
          { receiver_id: receiver.id },
        ),
        type === "wish",
      );
    });

    it(`follows the type of a ${type} before there is a Weave`, () => {
      assert.equal(
        goesToPost({ type, user_id: ann.id }, undefined),
        type === "wish",
      );
    });
  }

  it("names nobody before there is a Weave", () => {
    const { senderName, recipientName } = deliveryEnds(
      false,
      undefined,
      atPost,
      entered,
    );
    assert.deepEqual([senderName, recipientName], [undefined, undefined]);
  });
});

describe("requestQuotes", () => {
  it("asks for every vehicle in Chinese, with clean addresses and six-decimal coordinates", async () => {
    await requestQuotes(
      { lat: 25.03391234567, lng: 121.5645, address: "信義路五段7號5F" },
      { lat: 24.9924, lng: 121.52, address: "大智街1號號, " },
    );

    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /\/api\/lalamove\/quotation$/);
    assert.deepEqual(requests[0].body, {
      serviceTypes: ["MOTORCYCLE", "SUV", "VAN", "TRUCK175", "TRUCK349"],
      stops: [
        {
          coordinates: { lat: "25.033912", lng: "121.564500" },
          address: "信義路五段7號",
        },
        {
          coordinates: { lat: "24.992400", lng: "121.520000" },
          address: "大智街1號",
        },
      ],
      language: "zh_TW",
    });
  });

  it("reads the decimal strings the API returns for a post", async () => {
    await requestQuotes(
      { lat: "25.03390000", lng: "121.56450000", address: "A" },
      { lat: 24.9924, lng: 121.5203, address: "B" },
    );

    const { stops } = requests[0].body as {
      stops: { coordinates: unknown }[];
    };
    assert.deepEqual(stops[0].coordinates, {
      lat: "25.033900",
      lng: "121.564500",
    });
  });

  it("shows the 1.75 t truck as one vehicle, whichever code the city has for it", async () => {
    for (const code of ["TRUCK175", "TRUCK330"]) {
      response = { success: true, quotations: [quote(code, "800")] };

      assert.deepEqual(await requestQuotes(PICKUP, DROPOFF), {
        TRUCK175: { ...quote(code, "800"), serviceType: "TRUCK175" },
      });
    }
  });

  it("keeps the two trucks' own quotes", async () => {
    response = {
      success: true,
      quotations: [quote("TRUCK330", "800"), quote("TRUCK349", "1500")],
    };

    const quotes = await requestQuotes(PICKUP, DROPOFF);

    assert.equal(quotes.TRUCK175?.priceBreakdown.total, "800");
    assert.equal(quotes.TRUCK349?.priceBreakdown.total, "1500");
  });

  it("fails with ApiError when nothing was quoted", async () => {
    for (const empty of [
      { success: false },
      { success: true },
      { success: true, quotations: [] },
    ]) {
      response = empty;
      await assert.rejects(requestQuotes(PICKUP, DROPOFF), ApiError);
    }
  });
});

describe("pickQuote", () => {
  it("selects TRUCK175 when only TRUCK330 was quoted", async () => {
    response = {
      success: true,
      quotations: [quote("MOTORCYCLE", "90"), quote("TRUCK330", "800")],
    };

    const picked = pickQuote(await requestQuotes(PICKUP, DROPOFF), "TRUCK175");

    assert.equal(picked?.serviceType, "TRUCK175");
    assert.equal(picked?.priceBreakdown.total, "800");
  });

  it("falls back to the first quote when the vehicle was not quoted", async () => {
    response = {
      success: true,
      quotations: [quote("SUV", "200"), quote("TRUCK330", "800")],
    };

    const picked = pickQuote(await requestQuotes(PICKUP, DROPOFF), "VAN");

    assert.equal(picked?.serviceType, "SUV");
  });
});

describe("hasQuoteExpired", () => {
  const expiresAt = Date.parse("2027-01-01T00:05:00.000Z");

  it("expires a quote at its expiry time, not before", () => {
    assert.equal(hasQuoteExpired(quote("SUV", "200"), expiresAt - 1), false);
    assert.equal(hasQuoteExpired(quote("SUV", "200"), expiresAt), true);
  });

  it("does not expire a quote that has no expiry time", () => {
    assert.equal(
      hasQuoteExpired({ ...quote("SUV", "200"), expiresAt: "" }, expiresAt),
      false,
    );
  });
});

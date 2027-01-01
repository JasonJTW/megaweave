import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "@/lib/apiError";
import {
  hasQuoteExpired,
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

describe("requestQuotes", () => {
  it("asks for every vehicle in Chinese, with clean addresses and six-decimal coordinates", async () => {
    await requestQuotes(
      { lat: 25.03391234567, lng: 121.5645, address: "信義路五段7號5F" },
      { lat: 24.9924, lng: 121.52, address: "大智街1號號, " },
    );

    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /\/api\/lalamove\/quotation$/);
    assert.deepEqual(requests[0].body, {
      serviceTypes: ["MOTORCYCLE", "SUV", "VAN", "TRUCK175", "TRUCK330"],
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

  it("reads the decimal strings the API returns for a post, as the server does", async () => {
    await requestQuotes(
      { lat: "25.03390000", lng: "121.56450000", address: "A" },
      // What `post.lat + 0.02` makes of such a string.
      { lat: "25.033900000.02", lng: "121.564500000.02", address: "B" },
    );

    const { stops } = requests[0].body as {
      stops: { coordinates: unknown }[];
    };
    const coordinates = { lat: "25.033900", lng: "121.564500" };
    assert.deepEqual(stops[0].coordinates, coordinates);
    assert.deepEqual(stops[1].coordinates, coordinates);
  });

  it("fills in TRUCK175 from TRUCK330 where only the larger truck is quoted", async () => {
    response = { success: true, quotations: [quote("TRUCK330", "800")] };

    const quotes = await requestQuotes(PICKUP, DROPOFF);

    assert.deepEqual(quotes.TRUCK175, {
      ...quote("TRUCK330", "800"),
      serviceType: "TRUCK175",
    });
    assert.deepEqual(quotes.TRUCK330, quote("TRUCK330", "800"));
  });

  it("fills in TRUCK330 from TRUCK175 where only the smaller truck is quoted", async () => {
    response = { success: true, quotations: [quote("TRUCK175", "600")] };

    const quotes = await requestQuotes(PICKUP, DROPOFF);

    assert.deepEqual(quotes.TRUCK330, {
      ...quote("TRUCK175", "600"),
      serviceType: "TRUCK330",
    });
    assert.deepEqual(quotes.TRUCK175, quote("TRUCK175", "600"));
  });

  it("keeps both trucks' own quotes when both are quoted", async () => {
    response = {
      success: true,
      quotations: [quote("TRUCK175", "600"), quote("TRUCK330", "800")],
    };

    const quotes = await requestQuotes(PICKUP, DROPOFF);

    assert.equal(quotes.TRUCK175?.priceBreakdown.total, "600");
    assert.equal(quotes.TRUCK330?.priceBreakdown.total, "800");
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

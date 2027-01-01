//* The stops of a quotation are where checkout sends the driver (services/issuedQuotes.ts)
const createQuotation = jest.fn();

jest.mock("@lalamove/lalamove-js", () => ({
  ...jest.requireActual<object>("@lalamove/lalamove-js"),
  ClientModule: jest.fn(() => ({ Quotation: { create: createQuotation } })),
}));

import { requestLalamoveQuotation } from "./lalamove";

const submitted = [
  { coordinates: { lat: "25.01234567", lng: "121.5" }, address: "A 路 1 號" },
  { coordinates: { lat: "24.99", lng: "121.51234567" }, address: "B 路 2 號" },
];

beforeEach(() => {
  process.env.LALAMOVE_API_KEY = "test-key";
  process.env.LALAMOVE_API_SECRET = "test-secret";
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const quotedStops = async (stops?: object[]) => {
  createQuotation.mockResolvedValue({
    quotationId: "Q1",
    priceBreakdown: { total: "120" },
    stops,
  });
  const quotation = await requestLalamoveQuotation({
    serviceType: "MOTORCYCLE",
    stops: submitted,
  });
  return quotation.stops;
};

it("returns the stops Lalamove quoted", async () => {
  const stops = [
    { id: "S1", coordinates: { lat: "25.1", lng: "121.1" }, address: "C" },
    { id: "S2", coordinates: { lat: "25.2", lng: "121.2" }, address: "D" },
  ];

  expect(await quotedStops(stops)).toEqual(stops);
});

it("returns the stops as they were sent to Lalamove when its answer has none", async () => {
  expect(await quotedStops()).toEqual([
    {
      id: undefined,
      address: "A 路 1 號",
      coordinates: { lat: "25.012346", lng: "121.500000" },
    },
    {
      id: undefined,
      address: "B 路 2 號",
      coordinates: { lat: "24.990000", lng: "121.512346" },
    },
  ]);
  const [, payload] = createQuotation.mock.lastCall;
  expect(JSON.stringify(payload)).toContain("25.012346");
});

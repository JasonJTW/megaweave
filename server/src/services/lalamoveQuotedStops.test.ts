//* What checkout books from a quotation (services/issuedQuotes.ts) has to come from Lalamove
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

const quote = (answer: object) => {
  createQuotation.mockResolvedValue({
    quotationId: "Q1",
    expiresAt: "2027-01-02T03:04:05.00Z",
    priceBreakdown: { total: "120" },
    ...answer,
  });
  return requestLalamoveQuotation({
    serviceType: "MOTORCYCLE",
    stops: submitted,
  });
};
const quotedStops = async (stops?: object[]) => (await quote({ stops })).stops;

it("returns Lalamove's own quotation ID and expiry", async () => {
  expect(await quote({})).toMatchObject({
    quotationId: "Q1",
    expiresAt: "2027-01-02T03:04:05.00Z",
  });
});

it.each([
  ["a quotation ID", { quotationId: undefined }],
  ["an expiry", { expiresAt: undefined }],
  ["a readable expiry", { expiresAt: "soon" }],
])("refuses an answer without %s", async (_name, answer) => {
  await expect(quote(answer)).rejects.toThrow("without an ID or an expiry");
});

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

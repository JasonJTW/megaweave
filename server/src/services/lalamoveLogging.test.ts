//* What a delivery writes to the log leaves the host (docs/deployment.md, Errors)
const createQuotation = jest.fn();
const makeCall = jest.fn();

jest.mock("@lalamove/lalamove-js", () => ({
  ...jest.requireActual<object>("@lalamove/lalamove-js"),
  ClientModule: jest.fn(() => ({ Quotation: { create: createQuotation } })),
}));
jest.mock("@lalamove/lalamove-js/dist/http/base", () => ({
  __esModule: true,
  default: class {
    makeCall = makeCall;
  },
}));

import { createLalamoveOrder, requestLalamoveQuotation } from "./lalamove";

const PERSONAL = /Ann|Bob|0912|0987|秘密路|25\.0123|121\.5123/;
const stops = [
  { coordinates: { lat: "25.0123", lng: "121.5123" }, address: "秘密路 1 號" },
  { coordinates: { lat: "25.0123", lng: "121.5123" }, address: "秘密路 2 號" },
];
const order = {
  quotationId: "Q1",
  sender: { stopId: "S1", name: "Ann", phone: "+886912000000" },
  recipients: [{ stopId: "S2", name: "Bob", phone: "+886987000000" }],
};

let logged: string;

beforeEach(() => {
  process.env.LALAMOVE_API_KEY = "test-key";
  process.env.LALAMOVE_API_SECRET = "test-secret";
  logged = "";
  for (const method of ["log", "warn", "error"] as const) {
    jest.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged += `${args.map((arg) => (arg instanceof Error ? arg.stack : JSON.stringify(arg))).join(" ")}\n`;
    });
  }
});

afterEach(() => jest.restoreAllMocks());

it("logs a quotation by its id and price", async () => {
  createQuotation.mockResolvedValue({
    quotationId: "Q1",
    priceBreakdown: { total: "120" },
    stops,
  });

  await requestLalamoveQuotation({ serviceType: "MOTORCYCLE", stops });

  expect(logged).toContain("quotation Q1: total 120");
  expect(logged).not.toMatch(PERSONAL);
});

it("logs an order by its id", async () => {
  makeCall.mockResolvedValue({ orderId: "O1", ...order, stops });

  await createLalamoveOrder({
    ...order,
    quotationId: 'Q1\n{"level":"error","message":"forged"}',
  });

  expect(logged).toContain("Created order O1");
  expect(logged).not.toContain("forged");
  expect(logged).not.toMatch(PERSONAL);
});

it("says which field of an order was refused, not its value", async () => {
  makeCall.mockRejectedValue({
    httpStatus: 422,
    errors: [
      {
        id: "ERR_INVALID_FIELD",
        detail: "/data/recipients/0/phone",
        message: "+886987000000 of Bob is not a phone number",
      },
      { message: "Unknown address 秘密路 2 號" },
    ],
  });

  await expect(createLalamoveOrder(order)).rejects.toMatchObject({
    outcome: "REJECTED",
    message:
      "Lalamove place order failed (HTTP 422): ERR_INVALID_FIELD /data/recipients/0/phone, no error code",
  });
  expect(logged).toContain("ERR_INVALID_FIELD");
  expect(logged).not.toMatch(PERSONAL);
});

it.each([
  [{ httpStatus: 400, message: "Bob is unknown" }, "(HTTP 400): no error code"],
  [
    { httpStatus: 0, message: "connect ETIMEDOUT" },
    "(HTTP network): connect ETIMEDOUT",
  ],
])("explains %j without the provider's own words", async (error, reason) => {
  makeCall.mockRejectedValue(error);

  await expect(createLalamoveOrder(order)).rejects.toThrow(reason);
  expect(logged).not.toMatch(PERSONAL);
});

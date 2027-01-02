//* 1.75 噸貨車在北部叫 TRUCK330、在中南部叫 TRUCK175；3.49 噸是 TRUCK349，不能用小車代替（#3）
const createQuotation = jest.fn();

jest.mock("@lalamove/lalamove-js", () => ({
  ...jest.requireActual<object>("@lalamove/lalamove-js"),
  ClientModule: jest.fn(() => ({ Quotation: { create: createQuotation } })),
}));

import { requestLalamoveQuotation } from "./lalamove";

const stop = { coordinates: { lat: "25.03", lng: "121.56" }, address: "A" };

/** A city that offers these service types and names them when it refuses another. */
function cityOffers(...offered: string[]) {
  createQuotation.mockImplementation(
    async (_market: string, { serviceType }: { serviceType: string }) => {
      if (!offered.includes(serviceType)) {
        throw new Error(
          `ERR_INVALID_FIELD: serviceType must be one of ${offered.join(", ")}`,
        );
      }
      return {
        quotationId: `Q-${serviceType}`,
        expiresAt: "2099-01-01T00:00:00.00Z",
        priceBreakdown: { total: "800" },
      };
    },
  );
}

const quote = (serviceType: string) =>
  requestLalamoveQuotation({ serviceType, stops: [stop, stop] });

beforeEach(() => {
  process.env.LALAMOVE_API_KEY = "test-key";
  process.env.LALAMOVE_API_SECRET = "test-secret";
  createQuotation.mockReset();
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it.each([
  ["TRUCK175", "TRUCK330"],
  ["TRUCK330", "TRUCK175"],
])(
  "quotes the 1.75 t truck asked for as %s under the city's own code %s",
  async (asked, offered) => {
    cityOffers("VAN", offered);

    expect(await quote(asked)).toMatchObject({
      quotationId: `Q-${offered}`,
      serviceType: offered,
    });
  },
);

it("quotes the 3.49 t truck where it is offered", async () => {
  cityOffers("TRUCK330", "TRUCK349");

  expect(await quote("TRUCK349")).toMatchObject({ serviceType: "TRUCK349" });
});

it.each(["TRUCK330", "TRUCK175"])(
  "never quotes the smaller %s for the 3.49 t truck",
  async (offered) => {
    cityOffers("VAN", offered);

    await expect(quote("TRUCK349")).rejects.toThrow("serviceType");
    expect(createQuotation).toHaveBeenCalledTimes(1);
  },
);

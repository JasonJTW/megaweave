/**
 * Checkout against a real MySQL: which addresses may end up in delivery_orders (#255).
 */
import express, { type RequestHandler } from "express";
import type { RowDataPacket } from "mysql2/promise";
import { createPaymentRouter } from "./payments";
import { locationService } from "./services/locationService";
import { PaymentService } from "./services/payment/paymentService";
import type { IPaymentProvider } from "./services/payment/types";
import {
  createLocation,
  createPost,
  createUser,
  createWeave,
  type TestPost,
  type TestUser,
} from "./testUtils/db/fixtures";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import { request } from "./testUtils/testApi";
import dbPool from "./utils/db";
import { errorMiddleware } from "./utils/errorHandler";

jest.mock("./queue/queues", () => ({}));

const PICKUP = {
  fullAddress: "台北市信義區市府路1號",
  lat: 25.0375,
  lng: 121.5637,
};
const DROPOFF = {
  fullAddress: "新北市板橋區中山路一段161號",
  lat: 25.0124,
  lng: 121.4657,
};

const provider = {
  providerName: "ECPAY_AIO",
  createPaymentSession: async () => ({ provider: "ECPAY_AIO" }),
} as unknown as IPaymentProvider;

let caller: TestUser;
let post: TestPost;

const app = express();
app.use(express.json());
app.use(
  createPaymentRouter({
    paymentService: new PaymentService({
      dbPool,
      provider,
      enqueueDeliveryRefund: jest.fn(),
      scheduleDispatchCheck: jest.fn(),
      notifyDeliveryUser: jest.fn(),
    }),
    authMiddleware: ((req, _res, next) => {
      Object.assign(req, { user: { userId: caller.id } });
      next();
    }) as RequestHandler,
  }),
);
app.use(errorMiddleware);

beforeEach(async () => {
  await resetDb();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  caller = await createUser("Caller");
  const other = await createUser("Other account");
  post = await createPost(caller);
  await createWeave({
    postId: post.id,
    giverId: caller.id,
    receiverId: other.id,
    status: "approved",
  });
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

const checkout = (
  stops: { pickup: object; dropoff: object },
  overrides: object = {},
) =>
  request(app)
    .post("/checkout")
    .send({
      postId: post.id,
      serviceType: "MOTORCYCLE",
      quotationId: "Q1",
      feeTotal: 150,
      expiresAt: "2099-01-01T00:00:00Z",
      senderName: "A",
      senderPhone: "+886912345678",
      recipientName: "B",
      recipientPhone: "+886987654321",
      ...stops,
      ...overrides,
    });

async function deliveryOrders() {
  const [rows] = await dbPool.query<RowDataPacket[]>(
    "SELECT pickup_address_snapshot AS pickup, dropoff_address_snapshot AS dropoff FROM delivery_orders",
  );
  return rows;
}

describe("POST /checkout", () => {
  it.each(["pickup", "dropoff"] as const)(
    "refuses another user's location id as the %s, and creates no delivery order",
    async (stop) => {
      const locationId = await createLocation("Private home");

      const res = await checkout({
        pickup: PICKUP,
        dropoff: DROPOFF,
        [stop]: { locationId },
      });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_REQUEST");
      expect(await deliveryOrders()).toEqual([]);
    },
  );

  it.each([
    ["Google place id", "place-x", { placeId: "place-x" }],
    ["coordinates", "manual:25.0375000,121.5637000", {}],
  ])(
    "never copies the address another user stored under the same %s",
    async (_match, storedPlaceId, sent) => {
      await createLocation("Private home, 5F", {
        placeId: storedPlaceId,
        lat: PICKUP.lat,
        lng: PICKUP.lng,
      });

      const res = await checkout({
        pickup: { ...PICKUP, ...sent },
        dropoff: DROPOFF,
      });

      expect(res.status).toBe(200);
      expect(await deliveryOrders()).toEqual([
        { pickup: PICKUP.fullAddress, dropoff: DROPOFF.fullAddress },
      ]);
    },
  );

  it.each([
    ["place id", "place-x"],
    ["coordinate key", "manual:25.0375000,121.5637000"],
  ])(
    "does not tie the order to the coordinates another user stored under the same %s",
    async (_match, storedPlaceId) => {
      await createLocation("Private home", {
        placeId: storedPlaceId,
        lat: 24,
        lng: 120,
      });

      await checkout({
        pickup: { ...PICKUP, placeId: "place-x" },
        dropoff: DROPOFF,
      });

      const [rows] = await dbPool.query<RowDataPacket[]>(
        "SELECT l.lat, l.lng FROM delivery_orders d JOIN locations l ON l.id = d.pickup_location_id",
      );
      expect(rows.map(({ lat, lng }) => [Number(lat), Number(lng)])).toEqual([
        [PICKUP.lat, PICKUP.lng],
      ]);
    },
  );

  it.each([
    ["coordinates", { full_address: "Anything" }],
    [
      "coordinate key as a place id",
      { full_address: "Anything", place_id: "manual:25.0375000,121.5637000" },
    ],
    ["address and coordinates", { full_address: PICKUP.fullAddress }],
  ])(
    "never gives a post the row of a delivery stop with the same %s",
    async (_match, place) => {
      const res = await checkout({ pickup: PICKUP, dropoff: DROPOFF });
      expect(res.status).toBe(200);
      expect(await deliveryOrders()).toHaveLength(1);

      const postLocationId = await locationService.findOrCreateLocation(
        dbPool,
        {
          ...place,
          lat: PICKUP.lat,
          lng: PICKUP.lng,
        },
      );

      const [rows] = await dbPool.query<RowDataPacket[]>(
        "SELECT l.full_address FROM locations l JOIN delivery_orders d ON l.id IN (d.pickup_location_id, d.dropoff_location_id) WHERE l.id = ?",
        [postLocationId],
      );
      expect(rows).toEqual([]);
      const row = await locationService.getLocationById(postLocationId);
      expect(row?.full_address).toBe(place.full_address);
    },
  );

  it.each([
    [
      "the quotation has expired",
      async () => ({ expiresAt: "2020-01-01T00:00:00Z" }),
      400,
    ],
    [
      "the caller has no approved Weave",
      async () => {
        await dbPool.query("UPDATE weaves SET status = 'cancelled'");
        return {};
      },
      400,
    ],
    [
      "the order cannot be saved",
      async () => ({ serviceType: "x".repeat(51) }),
      500,
    ],
  ])("keeps no address when %s", async (_reason, arrange, status) => {
    jest.spyOn(console, "error").mockImplementation(() => {});

    const res = await checkout(
      { pickup: PICKUP, dropoff: DROPOFF },
      await arrange(),
    );

    expect(res.status).toBe(status);
    const [rows] = await dbPool.query<RowDataPacket[]>(
      "SELECT id FROM locations WHERE full_address IN (?, ?)",
      [PICKUP.fullAddress, DROPOFF.fullAddress],
    );
    expect(rows).toEqual([]);
  });

  it("creates the delivery order from the addresses sent", async () => {
    const res = await checkout({ pickup: PICKUP, dropoff: DROPOFF });

    expect(res.status).toBe(200);
    expect(await deliveryOrders()).toEqual([
      { pickup: PICKUP.fullAddress, dropoff: DROPOFF.fullAddress },
    ]);
  });
});

/**
 * Checkout against a real MySQL: which addresses may end up in delivery_orders (#255).
 */
import { randomUUID } from "node:crypto";
import express, { type RequestHandler } from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { createPaymentRouter } from "./payments";
import { PaymentService } from "./services/payment/paymentService";
import type { IPaymentProvider } from "./services/payment/types";
import {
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

/** An address some other user's delivery left in `locations`. */
async function strangersLocation(): Promise<number> {
  const [result] = await dbPool.execute<ResultSetHeader>(
    "INSERT INTO locations (place_id, full_address, lat, lng) VALUES (?, 'Private home', 24.1, 120.6)",
    [`place-${randomUUID()}`],
  );
  return result.insertId;
}

const checkout = (stops: { pickup: object; dropoff: object }) =>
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
      const locationId = await strangersLocation();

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

  it("creates the delivery order from the addresses sent", async () => {
    const res = await checkout({ pickup: PICKUP, dropoff: DROPOFF });

    expect(res.status).toBe(200);
    expect(await deliveryOrders()).toEqual([
      { pickup: PICKUP.fullAddress, dropoff: DROPOFF.fullAddress },
    ]);
  });
});

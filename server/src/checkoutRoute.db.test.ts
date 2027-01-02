/**
 * Quote → checkout, over both routers: what the payment, the order and the ECPay form say
 * comes from the quotation this server issued, never from the checkout body (#252), and its
 * addresses stay out of the `locations` rows that posts share (#255).
 * Only Lalamove, Redis and the session are fakes.
 */
import express from "express";
import type { RowDataPacket } from "mysql2/promise";
import { request } from "./testUtils/testApi";
import dbPool from "./utils/db";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import {
  createLocation,
  createOrg,
  createPost,
  createUnit,
  createUser,
  createWeave,
  type TestUser,
} from "./testUtils/db/fixtures";
import { errorMiddleware } from "./utils/errorHandler";
import lalamoveRouter from "./lalamove";
import { createPaymentRouter } from "./payments";
import { deliveryAccessFor } from "./services/delivery/access";
import { requestLalamoveQuotation } from "./services/lalamove";
import { locationService } from "./services/locationService";

const mockRedis = new Map<string, string>();
jest.mock("./utils/redis", () => ({
  getCacheRedisClient: () => ({
    set: async (key: string, value: string) => void mockRedis.set(key, value),
    get: async (key: string) => mockRedis.get(key) ?? null,
  }),
}));
jest.mock("./queue/queues", () => ({
  enqueueDeliveryRefund: jest.fn(),
  enqueueDispatchCheck: jest.fn(),
}));
jest.mock("./middleware/auth", () => ({
  ...jest.requireActual("./middleware/auth"),
  requireAuth: (
    req: { headers: Record<string, string>; user?: unknown },
    _res: unknown,
    next: () => void,
  ) => {
    req.user = { userId: Number(req.headers["x-user"]) };
    next();
  },
}));
jest.mock("./services/lalamove", () => ({
  ...jest.requireActual("./services/lalamove"),
  requestLalamoveQuotation: jest.fn(),
}));

const PICKUP = {
  coordinates: { lat: "25.033000", lng: "121.564000" },
  address: "台北市信義區市府路1號",
};
const DROPOFF = {
  coordinates: { lat: "24.992400", lng: "121.520300" },
  address: "新北市中和區景平路1號",
};
const MINUTE = 60_000;
//* DATETIME 沒有毫秒
const fromNow = (ms: number) =>
  new Date(Math.floor((Date.now() + ms) / 1000) * 1000);

const app = express();
app.use(express.json());
app.use("/api/lalamove", lalamoveRouter);
app.use("/api/payments", createPaymentRouter());
app.use(errorMiddleware);

let giver: TestUser;
let receiver: TestUser;
let postId: number;
let weaveId: number;

beforeEach(async () => {
  await resetDb();
  mockRedis.clear();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  giver = await createUser("giver");
  receiver = await createUser("receiver");
  postId = (await createPost(giver)).id;
  weaveId = await createWeave({
    postId,
    giverId: giver.id,
    receiverId: receiver.id,
    status: "approved",
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
afterAll(closeDatabase);

/** Asks for a quotation as the quote panel does; Lalamove answers with this one. */
function requestQuote(
  user: TestUser,
  {
    total = "2000",
    serviceType = "TRUCK330",
    expiresAt = fromNow(5 * MINUTE),
    stops = [PICKUP, DROPOFF],
  }: {
    total?: string;
    serviceType?: string;
    expiresAt?: Date;
    stops?: (typeof PICKUP)[];
  } = {},
) {
  jest.mocked(requestLalamoveQuotation).mockResolvedValue({
    quotationId: "Q-TRUCK",
    serviceType,
    expiresAt: expiresAt.toISOString(),
    priceBreakdown: { total, currency: "TWD" },
    distance: { value: "9000", unit: "m" },
    stops,
  });
  return request(app)
    .post("/api/lalamove/quotation")
    .set("X-User", String(user.id))
    .send({ serviceTypes: ["TRUCK330"], stops: [PICKUP, DROPOFF] });
}

async function quoteFor(...args: Parameters<typeof requestQuote>) {
  expect((await requestQuote(...args)).status).toBe(200);
}

const checkout = (user: TestUser, body: object = {}) =>
  request(app)
    .post("/api/payments/checkout")
    .set("X-User", String(user.id))
    .send({
      postId,
      weaveId,
      quotationId: "Q-TRUCK",
      senderName: "Alice",
      senderPhone: "+886912345678",
      recipientName: "Bob",
      recipientPhone: "+886987654321",
      //* 舊版 client 還會帶這些欄位；值故意和報價不同
      feeTotal: 1,
      expiresAt: "2099-01-01T00:00:00Z",
      serviceType: "MOTORCYCLE",
      pickup: { fullAddress: "高雄市鼓山區1號", lat: 22.6, lng: 120.3 },
      dropoff: { fullAddress: "高雄市鼓山區2號", lat: 22.7, lng: 120.4 },
      ...body,
    });

const rows = async (sql: string) =>
  (await dbPool.query<RowDataPacket[]>(sql))[0];

async function expectNothingRecorded() {
  expect(await rows("SELECT id FROM payments")).toEqual([]);
  expect(await rows("SELECT id FROM delivery_orders")).toEqual([]);
  //* 沒有訂單就不留下地址
  const [stops] = await dbPool.query<RowDataPacket[]>(
    "SELECT id FROM locations WHERE full_address IN (?, ?)",
    [PICKUP.address, DROPOFF.address],
  );
  expect(stops).toEqual([]);
}

it("charges the quoted price, whatever feeTotal the body carries", async () => {
  await quoteFor(receiver);

  const res = await checkout(receiver, { feeTotal: 1 });

  expect(res.status).toBe(200);
  expect(res.body.session.formData.TotalAmount).toBe("2000");
  expect(await rows("SELECT user_id, amount, status FROM payments")).toEqual([
    { user_id: receiver.id, amount: 2000, status: "PENDING" },
  ]);
  expect(await rows("SELECT fee_total FROM delivery_orders")).toEqual([
    { fee_total: 2000 },
  ]);
});

it("books the quoted vehicle, expiry and route for the Weave", async () => {
  const expiresAt = fromNow(5 * MINUTE);
  await quoteFor(receiver, { expiresAt });

  expect((await checkout(receiver)).status).toBe(200);

  expect(
    await rows(
      `SELECT d.weave_id, d.service_type, d.quotation_id, d.expires_at, d.status,
              d.pickup_address_snapshot, CAST(pu.lat AS DOUBLE) AS pickup_lat, CAST(pu.lng AS DOUBLE) AS pickup_lng,
              d.dropoff_address_snapshot, CAST(dr.lat AS DOUBLE) AS dropoff_lat, CAST(dr.lng AS DOUBLE) AS dropoff_lng
       FROM delivery_orders d
       JOIN locations pu ON pu.id = d.pickup_location_id
       JOIN locations dr ON dr.id = d.dropoff_location_id`,
    ),
  ).toEqual([
    {
      weave_id: weaveId,
      service_type: "TRUCK330",
      quotation_id: "Q-TRUCK",
      expires_at: expiresAt,
      status: "PAYMENT_PENDING",
      pickup_address_snapshot: PICKUP.address,
      pickup_lat: 25.033,
      pickup_lng: 121.564,
      dropoff_address_snapshot: DROPOFF.address,
      dropoff_lat: 24.9924,
      dropoff_lng: 121.5203,
    },
  ]);
});

it("refuses an expired quotation, whatever expiresAt the body carries", async () => {
  await quoteFor(receiver, { expiresAt: fromNow(5 * MINUTE) });
  jest.useFakeTimers({
    now: fromNow(6 * MINUTE),
    doNotFake: [
      "hrtime",
      "nextTick",
      "performance",
      "queueMicrotask",
      "setImmediate",
      "clearImmediate",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });

  const res = await checkout(receiver, { expiresAt: "2099-01-01T00:00:00Z" });

  expect(res.status).toBe(400);
  expect(res.body.code).toBe("QUOTATION_EXPIRED");
  await expectNothingRecorded();
});

it("refuses a quotation this server never issued", async () => {
  const res = await checkout(receiver, { quotationId: "MADE-UP" });

  expect(res.status).toBe(400);
  expect(res.body.code).toBe("INVALID_REQUEST");
  await expectNothingRecorded();
});

it("refuses a quotation issued to the other party of the Weave", async () => {
  await quoteFor(giver);

  const res = await checkout(receiver);

  expect(res.status).toBe(400);
  expect(res.body.code).toBe("INVALID_REQUEST");
  await expectNothingRecorded();
});

it.each<[string, Parameters<typeof requestQuote>[1]]>([
  ["has no price", { total: "0" }],
  ["is not priced in whole dollars", { total: "99.5" }],
  ["has a price that is no number", { total: true as unknown as string }],
  ["has expired", { expiresAt: fromNow(-MINUTE) }],
  ["has more than one drop-off", { stops: [PICKUP, DROPOFF, PICKUP] }],
  [
    "has a stop without an address",
    { stops: [PICKUP, { ...DROPOFF, address: " " }] },
  ],
  ...["", "north", "95"].map((lat): [string, { stops: (typeof PICKUP)[] }] => [
    `has a stop at latitude "${lat}"`,
    {
      stops: [
        PICKUP,
        { ...DROPOFF, coordinates: { ...DROPOFF.coordinates, lat } },
      ],
    },
  ]),
])("neither offers nor books a quotation that %s", async (_name, quote) => {
  jest.spyOn(console, "error").mockImplementation(() => {});

  const offer = await requestQuote(receiver, quote);
  expect(offer.status).toBe(502);
  expect(offer.body).toMatchObject({ code: "DELIVERY_PROVIDER_ERROR" });
  expect(offer.body).not.toHaveProperty("quotations");

  const res = await checkout(receiver);
  expect(res.status).toBe(400);
  expect(res.body.code).toBe("INVALID_REQUEST");
  await expectNothingRecorded();
});

it("refuses someone without an approved Weave for the post", async () => {
  const stranger = await createUser("stranger");
  await quoteFor(stranger);

  const res = await checkout(stranger);

  expect(res.status).toBe(400);
  expect(res.body.code).toBe("WEAVE_REQUIRED_FOR_DELIVERY");
  await expectNothingRecorded();
});

describe("with approved Weaves of two receivers on the post", () => {
  let other: TestUser;
  let otherWeaveId: number;

  beforeEach(async () => {
    other = await createUser("other");
    otherWeaveId = await createWeave({
      postId,
      giverId: giver.id,
      receiverId: other.id,
      status: "approved",
    });
  });

  it.each(["first", "second"])(
    "gives the delivery to the named Weave, the %s, and only its parties may see it",
    async (which) => {
      const [named, sees, blind] =
        which === "first"
          ? [weaveId, receiver, other]
          : [otherWeaveId, other, receiver];
      await quoteFor(giver);
      expect((await checkout(giver, { weaveId: named })).status).toBe(200);

      const [order] = await rows("SELECT id, weave_id FROM delivery_orders");
      expect(order.weave_id).toBe(named);
      const access = (user: TestUser) =>
        deliveryAccessFor(dbPool, String(order.id), {
          userId: user.id,
          role: "user",
        });
      expect(await access(sees)).toBe(true);
      expect(await access(blind)).toBe(false);
    },
  );

  it("refuses to guess when the body names no Weave, even if only one is left", async () => {
    await quoteFor(giver);
    //* 填的是這筆的資料；它取消後不能改掛到剩下的那筆
    await dbPool.execute(
      "UPDATE weaves SET status = 'cancelled' WHERE id = ?",
      [weaveId],
    );

    const res = await checkout(giver, { weaveId: undefined });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
    await expectNothingRecorded();
  });

  it("refuses a Weave the caller is no party to", async () => {
    await quoteFor(receiver);

    const res = await checkout(receiver, { weaveId: otherWeaveId });

    expect(res.status).toBe(400);
    await expectNothingRecorded();
  });

  it.each([
    ["weaveId", "1", "INVALID_REQUEST"],
    ["channel", "fax", "INVALID_REQUEST"],
    ["simulatePaid", "yes", "INVALID_REQUEST"],
    ["senderName", "", "VALIDATION_FAILED"],
    ["dropoffRemarks", "x".repeat(256), "VALIDATION_FAILED"],
  ])("refuses a bad %s (%j) with %s", async (field, value, code) => {
    await quoteFor(giver);

    const res = await checkout(giver, { [field]: value });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
  });

  it("refuses a Weave of another post", async () => {
    const elsewhere = await createWeave({
      postId: (await createPost(giver)).id,
      giverId: giver.id,
      receiverId: receiver.id,
      status: "approved",
    });
    await quoteFor(giver);

    const res = await checkout(giver, { weaveId: elsewhere });

    expect(res.status).toBe(400);
    await expectNothingRecorded();
  });

  it("refuses a Weave that is not approved", async () => {
    await dbPool.execute(
      "UPDATE weaves SET status = 'cancelled' WHERE id = ?",
      [otherWeaveId],
    );
    await quoteFor(giver);

    const res = await checkout(giver, { weaveId: otherWeaveId });

    expect(res.status).toBe(400);
    await expectNothingRecorded();
  });
});

it("refuses an org item, which is pickup only (PRD 0001 §5.1)", async () => {
  const org = await createOrg("Org");
  const unitId = await createUnit(org, "Unit");
  const orgPost = await createPost(giver, { org: { orgId: org.id, unitId } });
  const orgWeaveId = await createWeave({
    postId: orgPost.id,
    giverId: giver.id,
    receiverId: receiver.id,
    status: "approved",
  });
  await quoteFor(receiver);

  const res = await checkout(receiver, {
    postId: orgPost.id,
    weaveId: orgWeaveId,
  });

  expect(res.status).toBe(400);
  expect(res.body.code).toBe("ORG_ITEM_DELIVERY_UNAVAILABLE");
  await expectNothingRecorded();
});

it("records nothing when the order cannot be saved", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  await quoteFor(receiver, { serviceType: "x".repeat(51) });

  expect((await checkout(receiver)).status).toBe(500);

  await expectNothingRecorded();
});

it("never reads a stored location the body names by id", async () => {
  const locationId = await createLocation("Private home");
  await quoteFor(receiver);

  await checkout(receiver, { pickup: { locationId }, dropoff: { locationId } });

  expect(
    await rows(
      "SELECT pickup_address_snapshot AS pickup, dropoff_address_snapshot AS dropoff FROM delivery_orders",
    ),
  ).toEqual([{ pickup: PICKUP.address, dropoff: DROPOFF.address }]);
});

it("does not tie the order to the coordinates a post stored under the same key", async () => {
  await createLocation("Private home", {
    placeId: "manual:25.0330000,121.5640000",
    lat: 24,
    lng: 120,
  });
  await quoteFor(receiver);

  expect((await checkout(receiver)).status).toBe(200);

  expect(
    await rows(
      `SELECT CAST(l.lat AS DOUBLE) AS lat, CAST(l.lng AS DOUBLE) AS lng
       FROM delivery_orders d JOIN locations l ON l.id = d.pickup_location_id`,
    ),
  ).toEqual([{ lat: 25.033, lng: 121.564 }]);
});

it.each([
  ["coordinates", { full_address: "Anything" }],
  [
    "coordinate key as a place id",
    { full_address: "Anything", place_id: "manual:25.0330000,121.5640000" },
  ],
  ["address and coordinates", { full_address: PICKUP.address }],
])(
  "never gives a post the row of a delivery stop with the same %s",
  async (_match, place) => {
    await quoteFor(receiver);
    expect((await checkout(receiver)).status).toBe(200);
    const [order] = await rows(
      "SELECT pickup_location_id AS pickup, dropoff_location_id AS dropoff FROM delivery_orders",
    );

    const postLocationId = await locationService.findOrCreateLocation(dbPool, {
      ...place,
      lat: 25.033,
      lng: 121.564,
    });

    expect([order.pickup, order.dropoff]).not.toContain(postLocationId);
    const row = await locationService.getLocationById(postLocationId);
    expect(row?.full_address).toBe(place.full_address);
  },
);

it("shows the order's own address when its coordinates were stored before under another one", async () => {
  await dbPool.execute(
    `INSERT INTO locations (place_id, full_address, lat, lng)
     VALUES ('manual:25.0330000,121.5640000', 'Somebody else''s text', 25.033, 121.564)`,
  );
  await quoteFor(receiver);
  expect((await checkout(receiver)).status).toBe(200);
  const [{ id }] = await rows("SELECT id FROM delivery_orders");

  const res = await request(app)
    .get(`/api/lalamove/orders/${id}`)
    .set("X-User", String(receiver.id));

  expect(res.status).toBe(200);
  expect(
    res.body.order.stops.map((s: { address: string }) => s.address),
  ).toEqual([PICKUP.address, DROPOFF.address]);
});

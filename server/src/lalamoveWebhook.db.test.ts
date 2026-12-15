/**
 * Lalamove webhook against a real MySQL: what a signed driver event leaves in delivery_orders and
 * delivery_order_events (ADR 0011: no SQL fakes). Validation and broadcasts: lalamoveWebhook.test.ts
 */
import crypto, { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import dbPool from "./utils/db";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import { createUser } from "./testUtils/db/fixtures";
import { handleLalamoveWebhook } from "./lalamoveWebhook";

jest.mock("./queue/queues", () => ({
  enqueueDeliveryRefund: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("./utils/failureReporter", () => ({ reportFailure: jest.fn() }));

const SECRET = "test-secret";
const originalEnv = { ...process.env };

beforeEach(resetDb);
beforeEach(() => {
  process.env.LALAMOVE_API_SECRET = SECRET;
  process.env.NODE_ENV = "test";
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  process.env = { ...originalEnv };
  jest.restoreAllMocks();
});
afterAll(closeDatabase);

async function insert(
  sql: string,
  params: Array<string | number | null | Date>,
) {
  const [result] = await dbPool.execute<ResultSetHeader>(sql, params);
  return result.insertId;
}

async function deliveryOrder() {
  const user = await createUser("Webhook orderer");
  const paymentId = await insert(
    "INSERT INTO payments (user_id, merchant_trade_no, amount, status) VALUES (?, ?, 150, 'PAID')",
    [user.id, `MW${randomUUID().replace(/-/g, "").slice(0, 16)}`],
  );
  const location = () =>
    insert(
      "INSERT INTO locations (place_id, full_address, lat, lng) VALUES (?, 'Taipei', 25.03, 121.56)",
      [`place-${randomUUID()}`],
    );
  const lalamoveOrderId = `LL-${randomUUID().slice(0, 8)}`;
  const id = await insert(
    `INSERT INTO delivery_orders (
       user_id, payment_id, pickup_location_id, pickup_address_snapshot,
       dropoff_location_id, dropoff_address_snapshot, sender_name, sender_phone,
       recipient_name, recipient_phone, service_type, quotation_id, fee_total, expires_at,
       status, lalamove_order_id)
     VALUES (?, ?, ?, 'A', ?, 'B', 'S', '0900', 'R', '0911', 'MOTORCYCLE', ?, 150, ?, 'ASSIGNING_DRIVER', ?)`,
    [
      user.id,
      paymentId,
      await location(),
      await location(),
      `Q-${randomUUID()}`,
      new Date(Date.now() + 600_000),
      lalamoveOrderId,
    ],
  );
  return { id, lalamoveOrderId };
}

async function deliver(payload: unknown) {
  const raw = JSON.stringify(payload);
  const ts = String(Date.now());
  const signature = crypto
    .createHmac("sha256", SECRET)
    .update(`${ts}\r\nPOST\r\n/api/lalamove/webhook\r\n\r\n${raw}`)
    .digest("hex");
  const req = {
    body: Buffer.from(raw),
    headers: { "x-llm-signature": signature, "x-llm-timestamp": ts },
    app: { get: jest.fn() },
  } as unknown as Request;
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    locals: {},
  };
  await handleLalamoveWebhook(req, res as unknown as Response);
  return { raw, res };
}

async function driverColumns(id: number) {
  const [rows] = await dbPool.query<RowDataPacket[]>(
    "SELECT driver_name, driver_phone, driver_plate_number, raw_webhook_payload FROM delivery_orders WHERE id = ?",
    [id],
  );
  return rows[0];
}

async function auditRows(id: number) {
  const [rows] = await dbPool.query<RowDataPacket[]>(
    "SELECT event_id, event_status FROM delivery_order_events WHERE delivery_order_id = ?",
    [id],
  );
  return rows;
}

describe("a signed DRIVER_ASSIGNED event", () => {
  it("stores the driver and the raw payload, and records the event", async () => {
    const { id, lalamoveOrderId } = await deliveryOrder();
    const eventId = `E-${randomUUID()}`;
    const { raw, res } = await deliver({
      eventType: "DRIVER_ASSIGNED",
      eventId,
      data: {
        order: { orderId: lalamoveOrderId },
        driver: {
          name: "Wang",
          phone: "+886900000000",
          plateNumber: "ABC-123",
          extra: 1,
        },
      },
    });

    expect(res.status).toHaveBeenCalledWith(200);
    const stored = await driverColumns(id);
    expect(stored).toMatchObject({
      driver_name: "Wang",
      driver_phone: "+886900000000",
      driver_plate_number: "ABC-123",
    });
    expect(stored.raw_webhook_payload).toEqual(JSON.parse(raw));
    expect(await auditRows(id)).toEqual([
      { event_id: eventId, event_status: "DRIVER_ASSIGNED" },
    ]);
  });

  it("keeps the stored driver fields that a later event sends as null", async () => {
    const { id, lalamoveOrderId } = await deliveryOrder();
    await deliver({
      eventType: "DRIVER_ASSIGNED",
      eventId: `E-${randomUUID()}`,
      data: {
        order: { orderId: lalamoveOrderId },
        driver: {
          name: "Wang",
          phone: "+886900000000",
          plateNumber: "ABC-123",
        },
      },
    });
    await deliver({
      eventType: "DRIVER_ASSIGNED",
      eventId: null,
      data: {
        order: { orderId: lalamoveOrderId, quotationId: null, shareLink: null },
        driver: { name: "Lin", phone: null, plateNumber: null },
      },
    });

    expect(await driverColumns(id)).toMatchObject({
      driver_name: "Lin",
      driver_phone: "+886900000000",
      driver_plate_number: "ABC-123",
    });
  });
});

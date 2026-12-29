import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import dbPool from "../../utils/db";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import { createUser } from "../../testUtils/db/fixtures";
import { getLalamoveOrderDetail } from "../../services/lalamove";
import { enqueueDeliveryRefund } from "../queues";
import { processDeliveryReconciliation } from "./deliveryReconcile";

//* 每筆查詢前的 300ms 間隔不真的等
jest.mock("node:timers/promises", () => ({
  setTimeout: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../../services/lalamove", () => ({
  getLalamoveOrderDetail: jest.fn(),
}));
jest.mock("../../lalamove", () => ({
  mapLalamoveStatusToDbStatus: jest.requireActual("../../lalamoveWebhook")
    .mapLalamoveStatusToDbStatus,
}));
jest.mock("../../utils/socket", () => ({ getSocketBroadcaster: () => null }));
jest.mock("../queues", () => ({
  enqueueDeliveryRefund: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../../services/deliveryNotifier", () => ({
  notifyDeliveryUser: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../../services/payment/defaultPaymentService", () => ({
  createPaymentService: jest.fn(),
}));

beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

async function staleOrders() {
  const user = await createUser("orderer");
  const [location] = await dbPool.execute<ResultSetHeader>(
    "INSERT INTO locations (place_id, full_address, lat, lng) VALUES (?, 'Taipei', 25.03, 121.56)",
    [randomUUID()],
  );
  const orders: Array<{ id: number; lalamoveOrderId: string }> = [];
  for (let i = 0; i < 31; i++) {
    const [payment] = await dbPool.execute<ResultSetHeader>(
      "INSERT INTO payments (user_id, merchant_trade_no, amount, status) VALUES (?, ?, 150, 'PAID')",
      [user.id, `MW${randomUUID().replace(/-/g, "").slice(0, 16)}`],
    );
    const lalamoveOrderId = `LL-${i}`;
    const [order] = await dbPool.execute<ResultSetHeader>(
      `INSERT INTO delivery_orders (
         user_id, payment_id, pickup_location_id, pickup_address_snapshot,
         dropoff_location_id, dropoff_address_snapshot, sender_name, sender_phone,
         recipient_name, recipient_phone, service_type, quotation_id, fee_total,
         expires_at, status, lalamove_order_id, updated_at)
       VALUES (?, ?, ?, 'A', ?, 'B', 'S', '0900', 'R', '0911', 'MOTORCYCLE', ?, 150,
         NOW() + INTERVAL 1 HOUR, 'ASSIGNING_DRIVER', ?,
         NOW() - INTERVAL 1 DAY + INTERVAL ? SECOND)`,
      [
        user.id,
        payment.insertId,
        location.insertId,
        location.insertId,
        randomUUID(),
        lalamoveOrderId,
        i,
      ],
    );
    orders.push({ id: order.insertId, lalamoveOrderId });
  }
  return orders;
}

it("recovers a missed cancellation within two runs behind 30 unchanged orders", async () => {
  const orders = await staleOrders();
  const target = orders[30];
  (getLalamoveOrderDetail as jest.Mock).mockImplementation((id: string) =>
    Promise.resolve({
      status: id === target.lalamoveOrderId ? "CANCELLED" : "ASSIGNING_DRIVER",
    }),
  );

  const first = await processDeliveryReconciliation();
  expect(first.checkedCount).toBe(30);
  expect(getLalamoveOrderDetail).not.toHaveBeenCalledWith(
    target.lalamoveOrderId,
  );

  await processDeliveryReconciliation();

  const [[order]] = await dbPool.query<RowDataPacket[]>(
    "SELECT status, refund_due_at FROM delivery_orders WHERE id = ?",
    [target.id],
  );
  expect(order.status).toBe("CANCELLED");
  expect(order.refund_due_at).toBeInstanceOf(Date);
  expect(enqueueDeliveryRefund).toHaveBeenCalledWith({
    deliveryOrderId: target.id,
    reason: "CANCELLED",
  });
}, 30_000);

it("rotates past invalid, unmapped and failed lookups without changing updated_at", async () => {
  const orders = await staleOrders();
  const target = orders[30];
  const pickedUpIds = new Set(
    orders.slice(0, 10).map((o) => o.lalamoveOrderId),
  );
  const unknownIds = new Set(
    orders.slice(10, 20).map((o) => o.lalamoveOrderId),
  );
  await dbPool.execute(
    "UPDATE delivery_orders SET status = 'PICKED_UP', updated_at = updated_at WHERE id <= ?",
    [orders[9].id],
  );
  const [before] = await dbPool.query<RowDataPacket[]>(
    "SELECT id, status, updated_at FROM delivery_orders WHERE id <> ? ORDER BY id",
    [target.id],
  );
  (getLalamoveOrderDetail as jest.Mock).mockImplementation((id: string) => {
    if (id === target.lalamoveOrderId || pickedUpIds.has(id)) {
      return Promise.resolve({ status: "CANCELLED" });
    }
    if (unknownIds.has(id)) return Promise.resolve({ status: "UNKNOWN" });
    return Promise.reject(new Error("Lalamove order not found (404)"));
  });

  await processDeliveryReconciliation();

  const [checked] = await dbPool.query<RowDataPacket[]>(
    "SELECT id, status, updated_at, last_reconciled_at FROM delivery_orders WHERE id <> ? ORDER BY id",
    [target.id],
  );
  expect(checked).toMatchObject(before);
  expect(checked.every((row) => row.last_reconciled_at instanceof Date)).toBe(
    true,
  );
  expect(enqueueDeliveryRefund).not.toHaveBeenCalled();

  await processDeliveryReconciliation();

  const [[order]] = await dbPool.query<RowDataPacket[]>(
    "SELECT status, refund_due_at FROM delivery_orders WHERE id = ?",
    [target.id],
  );
  expect(order.status).toBe("CANCELLED");
  expect(order.refund_due_at).toBeInstanceOf(Date);
}, 30_000);

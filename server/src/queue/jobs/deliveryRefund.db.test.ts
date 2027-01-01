//* 退款重試整條路：對帳掃描 → 重跑 job → refund()，用真的 MySQL；佇列換成直接執行 processor
import { randomUUID } from "node:crypto";
import { UnrecoverableError, type Job } from "bullmq";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import dbPool from "../../utils/db";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import { createUser } from "../../testUtils/db/fixtures";
import { notifyDeliveryUser } from "../../services/deliveryNotifier";
import { REFUND_RETRY_GAPS_MINUTES } from "../../services/delivery/refundSweep";
import { PaymentService } from "../../services/payment/paymentService";
import type { IPaymentProvider } from "../../services/payment/types";
import { resumeDeliveryRefund } from "../queues";
import { processDeliveryReconciliation } from "./deliveryReconcile";
import {
  processDeliveryRefund,
  type DeliveryRefundJobData,
} from "./deliveryRefund";

jest.mock("../queues", () => ({ resumeDeliveryRefund: jest.fn() }));
jest.mock("../../services/lalamove", () => ({
  getLalamoveOrderDetail: jest.fn(),
}));
jest.mock("../../lalamove", () => ({ mapLalamoveStatusToDbStatus: jest.fn() }));
jest.mock("../../utils/socket", () => ({ getSocketBroadcaster: () => null }));
jest.mock("../../services/deliveryNotifier", () => ({
  notifyDeliveryUser: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../../services/payment/defaultPaymentService", () => ({
  createPaymentService: jest.fn(),
}));

const provider = {
  providerName: "MOCK_ECPAY",
  refundPayment: jest.fn(),
} as unknown as jest.Mocked<IPaymentProvider>;
const service = new PaymentService({
  dbPool,
  provider,
  findIssuedQuote: jest.fn(),
  enqueueDeliveryRefund: jest.fn(),
  scheduleDispatchCheck: jest.fn(),
  notifyDeliveryUser: jest.fn(),
});
const rejected = { isSuccess: false, rtnCode: 0, rtnMsg: "denied" };
const ATTEMPTS = REFUND_RETRY_GAPS_MINUTES.length + 1;

let alerts: string[];
beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  provider.refundPayment.mockReset();
  alerts = [];
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation((message) => {
    if (String(message).startsWith("[ALERT]")) alerts.push(String(message));
  });
  jest.mocked(resumeDeliveryRefund).mockImplementation(async (id) => {
    const job = {
      data: { deliveryOrderId: id, reason: "REFUND_SWEEP" },
      log: jest.fn(),
    } as unknown as Job<DeliveryRefundJobData>;
    await processDeliveryRefund(job, service).catch((err: unknown) => {
      if (!(err instanceof UnrecoverableError)) throw err;
    });
  });
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

async function owedOrder() {
  const user = await createUser("payer");
  const [location] = await dbPool.execute<ResultSetHeader>(
    "INSERT INTO locations (place_id, full_address, lat, lng) VALUES (?, 'Taipei', 25.03, 121.56)",
    [randomUUID()],
  );
  const [payment] = await dbPool.execute<ResultSetHeader>(
    `INSERT INTO payments (user_id, merchant_trade_no, trade_no, amount, status)
     VALUES (?, 'MW_RETRY_TEST', 'ECPAY_RETRY_TEST', 150, 'PAID')`,
    [user.id],
  );
  const [order] = await dbPool.execute<ResultSetHeader>(
    `INSERT INTO delivery_orders (
       user_id, payment_id, pickup_location_id, pickup_address_snapshot,
       dropoff_location_id, dropoff_address_snapshot, sender_name, sender_phone,
       recipient_name, recipient_phone, service_type, quotation_id, fee_total,
       expires_at, status, updated_at)
     VALUES (?, ?, ?, 'A', ?, 'B', 'S', '0900', 'R', '0911', 'MOTORCYCLE', ?, 150,
       NOW(), 'EXPIRED', NOW() - INTERVAL 1 HOUR)`,
    [
      user.id,
      payment.insertId,
      location.insertId,
      location.insertId,
      randomUUID(),
    ],
  );
  return { orderId: order.insertId, paymentId: payment.insertId };
}

/** 讓所有退款紀錄變舊，等同時間往後走 */
const passMinutes = (minutes: number) =>
  dbPool.query(
    "UPDATE payment_refunds SET updated_at = updated_at - INTERVAL ? MINUTE",
    [minutes],
  );
const paymentStatus = async (id: number) => {
  const [[row]] = await dbPool.query<RowDataPacket[]>(
    "SELECT status FROM payments WHERE id = ?",
    [id],
  );
  return row.status as string;
};

it("refunds on a later sweep once the provider accepts", async () => {
  const { orderId, paymentId } = await owedOrder();
  provider.refundPayment
    .mockResolvedValueOnce(rejected)
    .mockResolvedValueOnce({ isSuccess: true });

  await processDeliveryReconciliation();
  await processDeliveryReconciliation(); // the gap has not passed
  expect(provider.refundPayment).toHaveBeenCalledTimes(1);

  await passMinutes(REFUND_RETRY_GAPS_MINUTES[0]);
  await processDeliveryReconciliation();
  expect(provider.refundPayment).toHaveBeenCalledTimes(2);
  expect(await paymentStatus(paymentId)).toBe("REFUNDED");

  await passMinutes(100_000);
  await processDeliveryReconciliation();
  expect(provider.refundPayment).toHaveBeenCalledTimes(2);
  expect(jest.mocked(notifyDeliveryUser).mock.calls).toEqual([
    [orderId, "REFUNDED", "REFUND_SWEEP"],
  ]);
});

it("stops after the last retry with one notice and two alerts", async () => {
  const { orderId, paymentId } = await owedOrder();
  provider.refundPayment.mockResolvedValue(rejected);

  await processDeliveryReconciliation();
  for (const gap of [...REFUND_RETRY_GAPS_MINUTES, 100_000, 100_000]) {
    await passMinutes(gap);
    await processDeliveryReconciliation();
  }

  expect(provider.refundPayment).toHaveBeenCalledTimes(ATTEMPTS);
  expect(await paymentStatus(paymentId)).toBe("PAID");
  expect(jest.mocked(notifyDeliveryUser).mock.calls).toEqual([
    [orderId, "REFUND_FAILED"],
  ]);
  expect(alerts).toEqual([
    expect.stringContaining("attempt 1"),
    expect.stringContaining(`attempt ${ATTEMPTS}`),
  ]);
});

it("never sends a refund with an unknown outcome again; marking it SUCCESS settles the payment", async () => {
  const { orderId, paymentId } = await owedOrder();
  provider.refundPayment.mockRejectedValue(new Error("HTTP 502"));

  for (let i = 0; i < 3; i++) {
    await processDeliveryReconciliation();
    await passMinutes(100_000);
  }
  expect(provider.refundPayment).toHaveBeenCalledTimes(1);
  expect(alerts).toHaveLength(1);
  expect(jest.mocked(notifyDeliveryUser).mock.calls).toEqual([
    [orderId, "REFUND_FAILED"],
  ]);

  await dbPool.query("UPDATE payment_refunds SET status = 'SUCCESS'");
  await processDeliveryReconciliation();
  expect(provider.refundPayment).toHaveBeenCalledTimes(1);
  expect(await paymentStatus(paymentId)).toBe("REFUNDED");
  expect(notifyDeliveryUser).toHaveBeenLastCalledWith(
    orderId,
    "REFUNDED",
    "REFUND_SWEEP",
  );
});

it("alerts instead of paying twice when a worker died waiting for the provider", async () => {
  const { orderId, paymentId } = await owedOrder();
  await dbPool.query(
    `INSERT INTO payment_refunds (payment_id, merchant_refund_no, refund_amount, reason, status)
     VALUES (?, 'RF-CRASH', 150, 'test', 'PENDING')`,
    [paymentId],
  );
  await resumeDeliveryRefund(orderId); // BullMQ reruns the stalled job itself
  expect(provider.refundPayment).not.toHaveBeenCalled();
  expect(alerts).toEqual([expect.stringContaining("no recorded outcome")]);
  expect(notifyDeliveryUser).toHaveBeenCalledWith(orderId, "REFUND_FAILED");
});

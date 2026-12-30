import { Job } from "bullmq";
import dbPool from "../../utils/db";
import { notifyDeliveryUser } from "../../services/deliveryNotifier";
import {
  RefundUnresolvedError,
  type PaymentService,
} from "../../services/payment/paymentService";
import {
  processDeliveryRefund,
  RefundRunEndedError,
  type DeliveryRefundJobData,
} from "./deliveryRefund";

jest.mock("../../utils/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));
jest.mock("../../services/deliveryNotifier", () => ({
  notifyDeliveryUser: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../../services/payment/defaultPaymentService", () => ({
  createPaymentService: jest.fn(),
}));

const query = dbPool.query as jest.Mock;
const refund = jest.fn();
const service = { refund } as unknown as PaymentService;

function job(reason = "LALAMOVE_REJECTED") {
  return {
    data: { deliveryOrderId: 7, reason },
    log: jest.fn(),
  } as unknown as Job<DeliveryRefundJobData>;
}

function target(status: string, payment_status: string) {
  query.mockResolvedValueOnce([
    [{ user_id: 42, status, payment_id: 101, payment_status }],
  ]);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("processDeliveryRefund", () => {
  it("refunds a PAID payment of a Lalamove-terminated order and notifies the user", async () => {
    target("FAILED", "PAID");
    refund.mockResolvedValue({ isSuccess: true });

    await expect(processDeliveryRefund(job(), service)).resolves.toEqual({
      refunded: true,
    });
    expect(refund).toHaveBeenCalledWith(101, "AUTO_REFUND: LALAMOVE_REJECTED");
    expect(notifyDeliveryUser).toHaveBeenCalledWith(
      7,
      "REFUNDED",
      "LALAMOVE_REJECTED",
    );
  });

  it.each([
    ["FAILED", "REFUNDED"], // already refunded (retry / duplicate)
    ["FAILED", "PARTIAL_REFUNDED"], // needs manual handling
    ["COMPLETED", "PAID"], // order no longer terminal-failed
  ])("skips when delivery=%s payment=%s", async (status, paymentStatus) => {
    target(status, paymentStatus);
    await expect(processDeliveryRefund(job(), service)).resolves.toEqual({
      refunded: false,
    });
    expect(refund).not.toHaveBeenCalled();
  });

  it.each([
    { rejections: 1, alerts: 1, notices: 0 },
    { rejections: 2, alerts: 0, notices: 0 },
    { rejections: 8, alerts: 0, notices: 0 },
    { rejections: 9, alerts: 1, notices: 1 },
  ])(
    "ends the run after rejection $rejections: $alerts alert(s), $notices notice(s)",
    async ({ rejections, alerts, notices }) => {
      target("EXPIRED", "PAID");
      refund.mockResolvedValue({
        isSuccess: false,
        rejections,
        detail: "rtnCode=0 rtnMsg=denied",
      });
      await expect(
        processDeliveryRefund(job("LALAMOVE_EXPIRED"), service),
      ).rejects.toBeInstanceOf(RefundRunEndedError);

      expect(console.error).toHaveBeenCalledTimes(alerts);
      if (alerts)
        expect(console.error).toHaveBeenCalledWith(
          expect.stringMatching(/^\[ALERT\].*rtnMsg=denied/),
        );
      expect(notifyDeliveryUser).toHaveBeenCalledTimes(notices);
      if (notices)
        expect(notifyDeliveryUser).toHaveBeenCalledWith(7, "REFUND_FAILED");
    },
  );

  it("tells the user and stops when the outcome is unknown", async () => {
    target("FAILED", "PAID");
    refund.mockRejectedValue(new RefundUnresolvedError("left PENDING"));
    await expect(processDeliveryRefund(job(), service)).rejects.toBeInstanceOf(
      RefundRunEndedError,
    );
    expect(notifyDeliveryUser).toHaveBeenCalledTimes(1);
    expect(notifyDeliveryUser).toHaveBeenCalledWith(7, "REFUND_FAILED");
  });

  it("lets BullMQ retry an error from before the provider call, without telling the user", async () => {
    target("FAILED", "PAID");
    const dbDown = new Error("ECONNREFUSED");
    refund.mockRejectedValue(dbDown);
    await expect(processDeliveryRefund(job(), service)).rejects.toBe(dbDown);
    expect(notifyDeliveryUser).not.toHaveBeenCalled();
  });
});

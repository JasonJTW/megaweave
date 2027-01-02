import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import dbPool from "../../../utils/db";
import { closeDatabase, resetDb } from "../../../testUtils/db/reset";
import { createUser } from "../../../testUtils/db/fixtures";
import { ECPayAioProvider } from "../ecpay/ECPayAioProvider";
import { PaymentService, RefundUnresolvedError } from "../paymentService";
import type { IPaymentProvider } from "../types";

const provider: jest.Mocked<IPaymentProvider> = {
  providerName: "MOCK_ECPAY",
  createPaymentSession: jest.fn(),
  verifyAndParseCallback: jest.fn(),
  queryPayment: jest.fn(),
  refundPayment: jest.fn(),
};
const service = new PaymentService({
  dbPool,
  provider,
  findIssuedQuote: jest.fn(),
  enqueueDeliveryRefund: jest.fn(),
  scheduleDispatchCheck: jest.fn(),
  notifyDeliveryUser: jest.fn(),
});

beforeEach(async () => {
  await resetDb();
  jest.resetAllMocks();
});
afterAll(closeDatabase);

async function paidPayment() {
  const user = await createUser("refund-user");
  const [result] = await dbPool.execute<ResultSetHeader>(
    `INSERT INTO payments (user_id, merchant_trade_no, trade_no, amount, status)
     VALUES (?, 'MW_REFUND_TEST', 'ECPAY_REFUND_TEST', 150, 'PAID')`,
    [user.id],
  );
  return result.insertId;
}

async function refundState(paymentId: number) {
  const [payments] = await dbPool.query<RowDataPacket[]>(
    "SELECT status FROM payments WHERE id = ?",
    [paymentId],
  );
  const [refunds] = await dbPool.query<RowDataPacket[]>(
    "SELECT status, refund_amount, provider_refund_id FROM payment_refunds WHERE payment_id = ? ORDER BY id",
    [paymentId],
  );
  return { paymentStatus: payments[0].status, refunds: [...refunds] };
}

it("repairs a PAID payment already covered by a successful full refund without calling the provider", async () => {
  const paymentId = await paidPayment();
  await dbPool.execute(
    `INSERT INTO payment_refunds (payment_id, merchant_refund_no, refund_amount, reason, status)
     VALUES (?, 'RF_EXISTING', 150, 'previous attempt', 'SUCCESS')`,
    [paymentId],
  );

  await expect(service.refund(paymentId, "retry")).resolves.toEqual({
    isSuccess: true,
  });

  expect(provider.refundPayment).not.toHaveBeenCalled();
  expect(await refundState(paymentId)).toEqual({
    paymentStatus: "REFUNDED",
    refunds: [
      { status: "SUCCESS", refund_amount: 150, provider_refund_id: null },
    ],
  });
});

it("rolls back the refund result when recording the payment status fails", async () => {
  const paymentId = await paidPayment();
  provider.refundPayment.mockResolvedValue({
    isSuccess: true,
    refundId: "provider-refund",
  });
  await dbPool.query(`CREATE TRIGGER reject_refunded_payment BEFORE UPDATE ON payments
    FOR EACH ROW BEGIN
      IF NEW.status = 'REFUNDED' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test payment write failure';
      END IF;
    END`);
  try {
    const errorSpy = jest.spyOn(console, "error").mockImplementation();
    await expect(
      service.refund(paymentId, "test failure"),
    ).rejects.toBeInstanceOf(RefundUnresolvedError);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringMatching(/^\[ALERT\].*could not be recorded/),
      expect.objectContaining({ message: "test payment write failure" }),
    );
    errorSpy.mockRestore();
    expect(provider.refundPayment).toHaveBeenCalledTimes(1);
    expect(await refundState(paymentId)).toEqual({
      paymentStatus: "PAID",
      refunds: [
        { status: "PENDING", refund_amount: 150, provider_refund_id: null },
      ],
    });
  } finally {
    await dbPool.query("DROP TRIGGER reject_refunded_payment");
  }
});

it.each([
  { amount: undefined, refunded: 150, paymentStatus: "REFUNDED" },
  { amount: 50, refunded: 50, paymentStatus: "PARTIAL_REFUNDED" },
])(
  "records a normal $paymentStatus refund consistently",
  async ({ amount, refunded, paymentStatus }) => {
    const paymentId = await paidPayment();
    provider.refundPayment.mockResolvedValue({
      isSuccess: true,
      refundId: "provider-refund",
    });

    await expect(
      service.refund(paymentId, "normal refund", amount),
    ).resolves.toEqual({ isSuccess: true });

    expect(provider.refundPayment).toHaveBeenCalledTimes(1);
    expect(provider.refundPayment).toHaveBeenCalledWith({
      merchantTradeNo: "MW_REFUND_TEST",
      tradeNo: "ECPAY_REFUND_TEST",
      amount: refunded,
      paymentAmount: 150,
      reason: "normal refund",
    });
    expect(await refundState(paymentId)).toEqual({
      paymentStatus,
      refunds: [
        {
          status: "SUCCESS",
          refund_amount: refunded,
          provider_refund_id: "provider-refund",
        },
      ],
    });
  },
);

it("records REFUNDED when concurrent partial refunds together cover the payment", async () => {
  const paymentId = await paidPayment();
  let finishFirst!: (result: { isSuccess: boolean }) => void;
  let firstStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    firstStarted = resolve;
  });
  provider.refundPayment
    .mockImplementationOnce(() => {
      firstStarted();
      return new Promise((resolve) => {
        finishFirst = resolve;
      });
    })
    .mockResolvedValueOnce({ isSuccess: true });
  const first = service.refund(paymentId, "first partial refund", 50);
  try {
    await started;
    await expect(
      service.refund(paymentId, "second partial refund", 100),
    ).resolves.toEqual({ isSuccess: true });
  } finally {
    finishFirst({ isSuccess: true });
    await first;
  }

  expect(provider.refundPayment).toHaveBeenCalledTimes(2);
  expect(await refundState(paymentId)).toEqual({
    paymentStatus: "REFUNDED",
    refunds: [
      { status: "SUCCESS", refund_amount: 50, provider_refund_id: null },
      { status: "SUCCESS", refund_amount: 100, provider_refund_id: null },
    ],
  });
});

it("reports how often the provider has rejected the payment's refund", async () => {
  const paymentId = await paidPayment();
  provider.refundPayment.mockResolvedValue({
    isSuccess: false,
    rtnCode: 10000002,
    rtnMsg: "error_nopay",
  });
  for (const rejections of [1, 2]) {
    await expect(service.refund(paymentId, "rejected")).resolves.toEqual({
      isSuccess: false,
      rejections,
      detail: "rtnCode=10000002 rtnMsg=error_nopay",
    });
  }
  expect((await refundState(paymentId)).paymentStatus).toBe("PAID");
});

describe("with the ECPay provider", () => {
  const ecpayService = new PaymentService({
    dbPool,
    provider: new ECPayAioProvider({
      merchantId: "3002607",
      hashKey: "test-hash-key",
      hashIV: "test-hash-iv",
      host: "https://payment-stage.ecpay.com.tw",
    }),
    findIssuedQuote: jest.fn(),
    enqueueDeliveryRefund: jest.fn(),
    scheduleDispatchCheck: jest.fn(),
    notifyDeliveryUser: jest.fn(),
  });

  it.each([
    [
      "a 502 error page",
      () => new Response("<html>502</html>", { status: 502 }),
    ],
    ["a 200 body without RtnCode", () => new Response("<html>oops</html>")],
  ])(
    "leaves the refund PENDING after %s and never sends it again",
    async (_name, response) => {
      const paymentId = await paidPayment();
      const fetchSpy = jest
        .spyOn(global, "fetch")
        .mockImplementation(async () => response());
      const errorSpy = jest.spyOn(console, "error").mockImplementation();
      try {
        await expect(
          ecpayService.refund(paymentId, "first"),
        ).rejects.toBeInstanceOf(RefundUnresolvedError);
        await expect(
          ecpayService.refund(paymentId, "again"),
        ).rejects.toBeInstanceOf(RefundUnresolvedError);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(await refundState(paymentId)).toEqual({
          paymentStatus: "PAID",
          refunds: [
            { status: "PENDING", refund_amount: 150, provider_refund_id: null },
          ],
        });
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringMatching(/^\[ALERT\].*unknown outcome/),
          expect.objectContaining({
            message: expect.stringMatching(/no usable result/),
          }),
        );
      } finally {
        fetchSpy.mockRestore();
        errorSpy.mockRestore();
      }
    },
  );
});

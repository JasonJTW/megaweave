import { invokeHandler } from "./testUtils/invokeHandler";
import { createPaymentRouter, derivePaymentOutcome } from "./payments";
import { PaymentService } from "./services/payment/paymentService";
import { ECPayAioProvider } from "./services/payment/ecpay/ECPayAioProvider";
import { generateCheckMacValue } from "./services/payment/ecpay/cmv";
import { Pool } from "mysql2/promise";
import express, {
  Request,
  Response,
  NextFunction,
  RequestHandler,
} from "express";

interface RouterLayer {
  route?: {
    path: string;
    stack: Array<{ handle: RequestHandler }>;
  };
}

describe("Payment Routes (Seam 4: HTTP Endpoints & Webhook)", () => {
  let mockPaymentService: {
    createCheckoutOrder: jest.Mock;
    handlePaymentCallback: jest.Mock;
  };
  let router: express.Router;

  beforeEach(() => {
    mockPaymentService = {
      createCheckoutOrder: jest.fn(),
      handlePaymentCallback: jest.fn(),
    };

    router = createPaymentRouter({
      paymentService: mockPaymentService as unknown as PaymentService,
      authMiddleware: ((req: Request, _res: Response, next: NextFunction) => {
        (req as unknown as { user: { userId: number } }).user = { userId: 42 };
        next();
      }) as RequestHandler,
    });
  });

  describe("POST /checkout", () => {
    it("should validate input, invoke paymentService.createCheckoutOrder, and return session payload", async () => {
      mockPaymentService.createCheckoutOrder.mockResolvedValue({
        provider: "ECPAY_AIO",
        paymentMethod: "Credit",
        checkoutActionUrl:
          "https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5",
        formData: { MerchantTradeNo: "MW12345" },
        htmlForm: "<form>...</form>",
      });

      // Mock dbPool.query so resolveLocationId returns a stable id
      // NOTE: jest.mock hoists to module scope, but since we use { locationId } (not address data),
      // resolveLocationId short-circuits before querying the DB — no mock needed here.

      const req = {
        user: { userId: 42 },
        body: {
          postId: 99,
          serviceType: "MOTORCYCLE",
          quotationId: "QUOTE_12345",
          feeTotal: 150,
          expiresAt: "2099-03-01T12:00:00Z",
          // New schema: pass location objects (backend will resolve/create)
          pickup: {
            locationId: 1,
          },
          dropoff: {
            locationId: 2,
          },
          senderName: "Alice",
          senderPhone: "+886912345678",
          recipientName: "Bob",
          recipientPhone: "+886987654321",
        },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      const next = jest.fn();

      // Extract route handler directly
      const layers = router.stack as unknown as RouterLayer[];
      const layer = layers.find((l) => l.route?.path === "/checkout");
      const handler = layer?.route?.stack[1]?.handle;
      expect(handler).toBeDefined();

      if (handler) {
        await invokeHandler(handler, req, res, next);
      }

      expect(mockPaymentService.createCheckoutOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 42,
          postId: 99,
          quotationId: "QUOTE_12345",
          feeTotal: 150,
          pickupLocationId: 1,
          dropoffLocationId: 2,
        }),
      );
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          session: expect.objectContaining({
            checkoutActionUrl:
              "https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5",
          }),
        }),
      );
    });
  });

  describe("POST /ecpay/callback", () => {
    const req = {
      body: {
        MerchantID: "3002607",
        MerchantTradeNo: "MW12345",
        RtnCode: "1",
        CheckMacValue: "MOCK_CMV",
      },
    } as unknown as Request;

    async function invokeCallback(): Promise<Response> {
      const res = {
        status: jest.fn().mockReturnThis(),
        send: jest.fn(),
      } as unknown as Response;
      const layers = router.stack as unknown as RouterLayer[];
      const layer = layers.find((l) => l.route?.path === "/ecpay/callback");
      const handler = layer?.route?.stack[0]?.handle;
      expect(handler).toBeDefined();
      if (handler) await invokeHandler(handler, req, res, jest.fn());
      return res;
    }

    beforeEach(() => {
      jest.spyOn(console, "log").mockImplementation(() => {});
      jest.spyOn(console, "error").mockImplementation(() => {});
    });

    it.each(["PROCESSED", "IGNORED"] as const)(
      "responds 200 '1|OK' when the callback is %s",
      async (status) => {
        mockPaymentService.handlePaymentCallback.mockResolvedValue({
          status,
          message: "ok",
        });

        const res = await invokeCallback();

        expect(mockPaymentService.handlePaymentCallback).toHaveBeenCalledWith(
          req.body,
        );
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.send).toHaveBeenCalledWith("1|OK");
      },
    );

    it("responds 500 (so ECPay retries) when processing throws", async () => {
      mockPaymentService.handlePaymentCallback.mockRejectedValue(
        new Error("DB down"),
      );

      const res = await invokeCallback();

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).not.toHaveBeenCalledWith("1|OK");
    });

    it("does not acknowledge an invalid signature", async () => {
      mockPaymentService.handlePaymentCallback.mockResolvedValue({
        status: "FAILED",
        message: "Invalid payment signature",
      });

      const res = await invokeCallback();

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).not.toHaveBeenCalledWith("1|OK");
    });
  });
});

describe("simulated payments in production", () => {
  const config = {
    merchantId: "3002607",
    hashKey: "pwFHCqoQZGmho4w6",
    hashIV: "EkRm7iFT261dpevs",
    host: "https://payment.ecpay.com.tw",
  };
  const nodeEnv = process.env.NODE_ENV;
  const dbPool = { query: jest.fn(), getConnection: jest.fn() };
  const createLalamoveOrder = jest.fn();

  /** Posts through the route to a real PaymentService and ECPay provider */
  async function post(path: string, body: Record<string, unknown>) {
    const router = createPaymentRouter({
      paymentService: new PaymentService({
        dbPool: dbPool as unknown as Pool,
        provider: new ECPayAioProvider(config),
        lalamoveService: { createLalamoveOrder },
        enqueueDeliveryRefund: jest.fn(),
        scheduleDispatchCheck: jest.fn(),
        notifyDeliveryUser: jest.fn(),
      }),
      authMiddleware: (_req, _res, next) => next(),
    });
    const layers = router.stack as unknown as RouterLayer[];
    const handler = layers
      .find((l) => l.route?.path === path)
      ?.route?.stack.at(-1)?.handle;
    if (!handler) throw new Error(`No route ${path}`);
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      send: jest.fn(),
    } as unknown as Response;
    const req = { user: { userId: 42 }, body } as unknown as Request;
    await invokeHandler(handler, req, res);
    return res;
  }

  let log: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    log = jest.spyOn(console, "log").mockImplementation(() => {});
    process.env.NODE_ENV = "production";
  });
  afterEach(() => {
    process.env.NODE_ENV = nodeEnv;
  });

  it("rejects a checkout with simulatePaid before creating a payment", async () => {
    const res = await post("/checkout", {
      postId: 99,
      serviceType: "MOTORCYCLE",
      quotationId: "QUOTE_12345",
      feeTotal: 150,
      expiresAt: "2099-03-01T12:00:00Z",
      pickup: { locationId: 1 },
      dropoff: { locationId: 2 },
      senderName: "Alice",
      senderPhone: "+886912345678",
      recipientName: "Bob",
      recipientPhone: "+886987654321",
      simulatePaid: true,
    });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: "INVALID_REQUEST" }),
    );
    expect(dbPool.query).not.toHaveBeenCalled();
    expect(dbPool.getConnection).not.toHaveBeenCalled();
  });

  it("acknowledges and logs a simulated callback without touching the payment", async () => {
    const payload: Record<string, string> = {
      MerchantID: config.merchantId,
      MerchantTradeNo: "MW12345",
      RtnCode: "1",
      SimulatePaid: "1",
    };
    payload.CheckMacValue = generateCheckMacValue(
      payload,
      config.hashKey,
      config.hashIV,
    );

    const res = await post("/ecpay/callback", payload);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith("1|OK");
    expect(log).toHaveBeenCalledWith(
      "[ECPay Callback] MW12345: IGNORED - Simulated payment ignored in production",
    );
    expect(dbPool.query).not.toHaveBeenCalled();
    expect(dbPool.getConnection).not.toHaveBeenCalled();
    expect(createLalamoveOrder).not.toHaveBeenCalled();
  });
});

describe("derivePaymentOutcome", () => {
  it.each([
    ["PENDING", "PAYMENT_PENDING", null, "AWAITING_PAYMENT"],
    ["FAILED", "PAYMENT_PENDING", null, "PAYMENT_FAILED"],
    ["CANCELLED", "EXPIRED", null, "PAYMENT_FAILED"],
    ["PAID", "ORDER_PLACING", null, "PLACING"],
    ["PAID", "ASSIGNING_DRIVER", "L1", "DISPATCHED"],
    // T2 failed: still PAID until the refund job completes — must not look like success
    ["PAID", "FAILED", null, "REFUNDING"],
    ["PAID", "EXPIRED", null, "REFUNDING"],
    ["PAID", "CANCELLED", null, "REFUNDING"],
    ["PAID", "CANCELLED", "LL1", "REFUNDING"],
    // orphan Lalamove order linked to a failed delivery order is not a successful dispatch
    ["PAID", "FAILED", "L1", "REFUNDING"],
    ["REFUNDED", "FAILED", null, "REFUNDED"],
    ["PARTIAL_REFUNDED", "FAILED", null, "REFUNDED"],
  ])(
    "payment=%s delivery=%s lalamove=%s → %s",
    (payment, delivery, lalamoveId, expected) => {
      expect(derivePaymentOutcome(payment, delivery, lalamoveId)).toBe(
        expected,
      );
    },
  );
});

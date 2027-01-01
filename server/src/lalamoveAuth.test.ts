import { invokeHandler } from "./testUtils/invokeHandler";
import { Request, Response, RequestHandler } from "express";
import lalamoveRouter from "./lalamove";
import dbPool from "./utils/db";
import * as lalamoveService from "./services/lalamove";
import { transitionDeliveryOrder } from "./services/delivery";

// Mock dependencies
jest.mock("./utils/db", () => ({
  query: jest.fn(),
  execute: jest.fn(),
}));

jest.mock("./services/lalamove", () => ({
  ...jest.requireActual("./services/lalamove"),
  cancelLalamoveOrder: jest.fn(),
  getLalamoveDriverDetail: jest.fn(),
  getLalamoveOrderDetail: jest.fn(),
}));

//* 狀態轉移與副作用由 DeliveryOrder module 負責（delivery.db.test.ts）；這裡只驗路由怎麼呼叫它
jest.mock("./services/delivery", () => ({
  ...jest.requireActual("./services/delivery"),
  transitionDeliveryOrder: jest.fn().mockResolvedValue({ applied: true }),
}));
jest.mock("./queue/queues", () => ({ enqueueDeliveryRefund: jest.fn() }));

jest.mock("./middleware/auth", () => ({
  requireAuth: (req: Request, res: Response, next: () => void) => {
    // If req has user attached, proceed; otherwise 401
    if ((req as unknown as { user?: { userId: number } }).user) {
      next();
    } else {
      res.status(401).json({ errorMessage: "Please login first" });
    }
  },
}));

interface RouterLayer {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: RequestHandler }>;
  };
}

function getRouteHandlers(
  path: string,
  method: "get" | "post" | "delete",
): RequestHandler[] {
  const layers = (lalamoveRouter as unknown as { stack: RouterLayer[] }).stack;
  const match = layers.find(
    (l) => l.route?.path === path && l.route?.methods[method] === true,
  );
  if (!match || !match.route) {
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
  }
  return match.route.stack.map((s) => s.handle);
}

describe("Lalamove Routes Authentication & Ownership Protection", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  //* 叫車只能經由付款流程（paymentService 建 delivery_orders 後派單）；
  //* 曾有一條只檢查登入就直接向 Lalamove 下單的 POST /orders
  it("does not expose POST /orders for placing orders outside the payment flow", () => {
    const layers = (lalamoveRouter as unknown as { stack: RouterLayer[] })
      .stack;
    const placeOrder = layers.find(
      (l) => l.route?.path === "/orders" && l.route?.methods.post === true,
    );
    expect(placeOrder).toBeUndefined();
  });

  describe("GET /orders/:orderId", () => {
    const handlers = getRouteHandlers("/orders/:orderId", "get");
    const authMiddleware = handlers[0];
    const orderHandler = handlers[1];

    it("should reject unauthenticated request with 401", async () => {
      const req = {
        params: { orderId: "LALA_123" },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      const next = jest.fn();

      await invokeHandler(authMiddleware, req, res, next);
      expect(res.status).toHaveBeenCalledWith(401);
      expect(next).not.toHaveBeenCalledWith();
    });

    it("should reject non-existent order request with 404", async () => {
      (dbPool.query as jest.Mock).mockResolvedValueOnce([[]]);

      const req = {
        user: { userId: 99, role: "user" },
        params: { orderId: "LALA_123" },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await invokeHandler(orderHandler, req, res, jest.fn());

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        code: "DELIVERY_ORDER_NOT_FOUND",
        errorMessage: "Delivery order not found",
      });
    });

    it("should reject non-owner request with 403 (and NOT pass-through to remote API)", async () => {
      // Order exists with user_id: 14, but requester is user: 99
      (dbPool.query as jest.Mock).mockResolvedValueOnce([
        [{ id: 1, orderer_id: 14, post_author_id: 59 }],
      ]);

      const req = {
        user: { userId: 99, role: "user" },
        params: { orderId: "LALA_123" },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await invokeHandler(orderHandler, req, res, jest.fn());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({
        code: "FORBIDDEN",
        errorMessage:
          "Forbidden: You do not have permission to view this order",
      });
    });

    it("should return order details for authorized owner", async () => {
      const mockOrderRow = {
        id: 1,
        orderer_id: 42,
        post_author_id: 59,
        status: "ASSIGNING_DRIVER",
        driver_name: null,
        driver_phone: null,
        driver_plate_number: null,
        lalamove_order_id: "LALA_123",
        share_link: "https://lala.link/track",
        service_type: "MOTORCYCLE",
        fee_total: 120,
        updated_at: "2026-09-06T12:00:00Z",
        sender_name: "Alice",
        sender_phone: "0912345678",
        recipient_name: "Bob",
        recipient_phone: "0987654321",
        pickup_address_snapshot: "Taipei 101",
        // The shared `locations` row may hold what another user typed
        pickup_full_address: "Private home",
        pickup_lat: "25.0339",
        pickup_lng: "121.5645",
        dropoff_address_snapshot: "Taipei Main Station",
        dropoff_full_address: "Private home",
        dropoff_lat: "25.0478",
        dropoff_lng: "121.5170",
      };
      (dbPool.query as jest.Mock).mockResolvedValueOnce([[mockOrderRow]]);

      const req = {
        user: { userId: 42, role: "user" },
        params: { orderId: "LALA_123" },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await invokeHandler(orderHandler, req, res, jest.fn());

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          order: expect.objectContaining({
            orderId: "LALA_123",
            status: "ASSIGNING_DRIVER",
            shareLink: "https://lala.link/track",
            stops: [
              expect.objectContaining({ address: "Taipei 101" }),
              expect.objectContaining({ address: "Taipei Main Station" }),
            ],
            _source: "db",
          }),
        }),
      );
    });
  });

  describe("DELETE /orders/:orderId", () => {
    const handlers = getRouteHandlers("/orders/:orderId", "delete");
    const authMiddleware = handlers[0];
    const cancelHandler = handlers[1];

    it("should reject unauthenticated request with 401", async () => {
      const req = {
        params: { orderId: "LALA_123" },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await invokeHandler(authMiddleware, req, res, jest.fn());
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it("should reject cancellation if user is not the order creator and not admin", async () => {
      // Order belongs to user 88, but requester is user 99
      (dbPool.query as jest.Mock).mockResolvedValueOnce([
        [{ id: 1, status: "ASSIGNING_DRIVER", user_id: 88 }],
      ]);

      const req = {
        user: { userId: 99, role: "user" },
        params: { orderId: "LALA_123" },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await invokeHandler(cancelHandler, req, res, jest.fn());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({
        code: "FORBIDDEN",
        errorMessage: "Forbidden: You cannot cancel this order",
      });
      expect(lalamoveService.cancelLalamoveOrder).not.toHaveBeenCalled();
    });

    it("should reject cancellation if status is COMPLETED or non-cancellable", async () => {
      (dbPool.query as jest.Mock).mockResolvedValueOnce([
        [{ id: 1, status: "COMPLETED", user_id: 42 }],
      ]);

      const req = {
        user: { userId: 42, role: "user" },
        params: { orderId: "LALA_123" },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await invokeHandler(cancelHandler, req, res, jest.fn());

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        code: "ORDER_NOT_CANCELLABLE",
        errorMessage: "Cannot cancel order with current status: COMPLETED",
      });
      expect(lalamoveService.cancelLalamoveOrder).not.toHaveBeenCalled();
    });

    const cancelRequest = () => {
      const req = {
        user: { userId: 42, role: "user" },
        params: { orderId: "LALA_123" },
        app: { get: jest.fn().mockReturnValue(null) },
      } as unknown as Request;
      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        locals: {},
      } as unknown as Response;
      return { req, res };
    };

    it("cancels at Lalamove first, then moves the order to CANCELLED with a user-cancel refund", async () => {
      (dbPool.query as jest.Mock).mockResolvedValueOnce([
        [
          {
            id: 1,
            status: "ASSIGNING_DRIVER",
            user_id: 42,
            lalamove_order_id: "LALA_123",
          },
        ],
      ]);
      (lalamoveService.cancelLalamoveOrder as jest.Mock).mockResolvedValueOnce({
        orderId: "LALA_123",
        status: "CANCELED",
      });
      const { req, res } = cancelRequest();

      await invokeHandler(cancelHandler, req, res, jest.fn());

      expect(lalamoveService.cancelLalamoveOrder).toHaveBeenCalledWith(
        "LALA_123",
      );
      expect(transitionDeliveryOrder).toHaveBeenCalledWith(
        dbPool,
        { lalamoveOrderId: "LALA_123" },
        "CANCELLED",
        expect.objectContaining({
          source: "user",
          refundReason: "USER_CANCELLED",
        }),
      );
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        result: { orderId: "LALA_123", status: "CANCELED" },
      });
    });

    it("lets Lalamove refuse (409): answers ORDER_NOT_CANCELLABLE and syncs the real status, without cancelling", async () => {
      (dbPool.query as jest.Mock).mockResolvedValueOnce([
        [
          {
            id: 1,
            status: "ON_GOING",
            user_id: 42,
            lalamove_order_id: "LALA_123",
          },
        ],
      ]);
      (lalamoveService.cancelLalamoveOrder as jest.Mock).mockRejectedValueOnce(
        Object.assign(new Error("ERR_CANCELLATION_FORBIDDEN"), {
          httpStatus: 409,
        }),
      );
      (
        lalamoveService.getLalamoveOrderDetail as jest.Mock
      ).mockResolvedValueOnce({
        status: "PICKED_UP",
      });
      const { req, res } = cancelRequest();

      await invokeHandler(cancelHandler, req, res, jest.fn());

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: "ORDER_NOT_CANCELLABLE" }),
      );
      expect(transitionDeliveryOrder).toHaveBeenCalledTimes(1);
      expect(transitionDeliveryOrder).toHaveBeenCalledWith(
        dbPool,
        { lalamoveOrderId: "LALA_123" },
        "PICKED_UP",
        expect.anything(),
      );
    });

    it.each([
      ["delete", "/orders/:orderId"],
      ["post", "/orders/:orderId/cancel"],
    ] as const)(
      "%s %s rejects cancellation when the unpaid order transition was not applied",
      async (method, path) => {
        (dbPool.query as jest.Mock).mockResolvedValueOnce([
          [
            {
              id: 1,
              status: "PAYMENT_PENDING",
              user_id: 42,
              lalamove_order_id: null,
            },
          ],
        ]);
        (transitionDeliveryOrder as jest.Mock).mockResolvedValueOnce({
          applied: false,
        });
        const { req, res } = cancelRequest();
        req.params.orderId = "1";

        await invokeHandler(
          getRouteHandlers(path, method)[1],
          req,
          res,
          jest.fn(),
        );

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({ code: "ORDER_NOT_CANCELLABLE" }),
        );
        expect(lalamoveService.cancelLalamoveOrder).not.toHaveBeenCalled();
      },
    );

    it("cancels locally when no Lalamove order was placed yet (still awaiting payment)", async () => {
      (dbPool.query as jest.Mock).mockResolvedValueOnce([
        [
          {
            id: 1,
            status: "PAYMENT_PENDING",
            user_id: 42,
            lalamove_order_id: null,
          },
        ],
      ]);
      (transitionDeliveryOrder as jest.Mock).mockResolvedValueOnce({
        applied: true,
      });
      const { req, res } = cancelRequest();
      req.params.orderId = "1";

      await invokeHandler(cancelHandler, req, res, jest.fn());

      expect(lalamoveService.cancelLalamoveOrder).not.toHaveBeenCalled();
      expect(transitionDeliveryOrder).toHaveBeenCalledWith(
        dbPool,
        { id: 1 },
        "CANCELLED",
        expect.objectContaining({ source: "user" }),
      );
      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        result: { success: true, orderId: "1" },
      });
    });
  });

  describe("GET /orders/:orderId/driver", () => {
    const handlers = getRouteHandlers("/orders/:orderId/driver", "get");
    const driverHandler = handlers[1];

    it("should return 404 if order does not exist", async () => {
      (dbPool.query as jest.Mock).mockResolvedValueOnce([[]]);

      const req = {
        user: { userId: 99, role: "user" },
        params: { orderId: "LALA_123" },
        query: { driverId: "DRV_1" },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await invokeHandler(driverHandler, req, res, jest.fn());

      expect(res.status).toHaveBeenCalledWith(404);
      expect(lalamoveService.getLalamoveDriverDetail).not.toHaveBeenCalled();
    });

    it("should return 403 if user is not authorized to view driver", async () => {
      (dbPool.query as jest.Mock).mockResolvedValueOnce([
        [{ id: 1, orderer_id: 14, post_author_id: 59 }],
      ]);

      const req = {
        user: { userId: 99, role: "user" },
        params: { orderId: "LALA_123" },
        query: { driverId: "DRV_1" },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await invokeHandler(driverHandler, req, res, jest.fn());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(lalamoveService.getLalamoveDriverDetail).not.toHaveBeenCalled();
    });

    it("should return driver detail if user is authorized", async () => {
      (dbPool.query as jest.Mock).mockResolvedValueOnce([
        [
          {
            id: 1,
            orderer_id: 42,
            post_author_id: 59,
            lalamove_order_id: "LALA_123",
          },
        ],
      ]);
      (
        lalamoveService.getLalamoveDriverDetail as jest.Mock
      ).mockResolvedValueOnce({
        name: "Driver Lee",
        phone: "0900111222",
      });

      const req = {
        user: { userId: 42, role: "user" },
        params: { orderId: "LALA_123" },
        query: { driverId: "DRV_1" },
      } as unknown as Request;

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      } as unknown as Response;

      await invokeHandler(driverHandler, req, res, jest.fn());

      expect(lalamoveService.getLalamoveDriverDetail).toHaveBeenCalledWith(
        "LALA_123",
        "DRV_1",
      );
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        driver: { name: "Driver Lee", phone: "0900111222" },
      });
    });
  });
});

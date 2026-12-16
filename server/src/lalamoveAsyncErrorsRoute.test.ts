import express, { NextFunction, Request, Response } from "express";
import lalamoveRouter from "./lalamove";
import dbPool from "./utils/db";
import { transitionDeliveryOrder } from "./services/delivery";
import { errorMiddleware } from "./utils/errorHandler";
import { request } from "./testUtils/testApi";

jest.mock("./utils/db", () => ({ query: jest.fn() }));
jest.mock("./services/delivery", () => ({
  ...jest.requireActual("./services/delivery"),
  transitionDeliveryOrder: jest.fn(),
}));
jest.mock("./middleware/auth", () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    Object.assign(req, { user: { userId: 42, role: "user" } });
    next();
  },
}));

describe("Lalamove route async errors", () => {
  it("returns a generic 500 when cancelling an unpaid order fails unexpectedly", async () => {
    jest.mocked(dbPool.query).mockResolvedValueOnce([
      [
        {
          id: 1,
          status: "PAYMENT_PENDING",
          user_id: 42,
          lalamove_order_id: null,
        },
      ],
      [],
    ] as never);
    jest
      .mocked(transitionDeliveryOrder)
      .mockRejectedValueOnce(new Error("db down"));
    const logError = jest.spyOn(console, "error").mockImplementation(() => {});
    const app = express();
    app.use("/api/lalamove", lalamoveRouter);
    app.use(errorMiddleware);

    try {
      const res = await request(app)
        .delete("/api/lalamove/orders/1")
        .timeout(1000);

      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        code: "INTERNAL_ERROR",
        errorMessage: "Internal server error",
      });
    } finally {
      logError.mockRestore();
    }
  });
});

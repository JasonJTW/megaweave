import express, { NextFunction, Request, Response } from "express";
import { AuthenticatedRequest } from "../middleware/auth";
import { HttpError } from "./httpError";
import { request } from "../testUtils/testApi";
import { asyncHandler } from "./asyncHandler";
import { errorMiddleware } from "./errorHandler";

describe("asyncHandler", () => {
  it("forwards a rejection after await to a sanitized HTTP response", async () => {
    const app = express();
    app.get(
      "/",
      asyncHandler(async () => {
        await Promise.resolve();
        throw new Error("ER_SECRET select * from users");
      }),
    );
    app.use(errorMiddleware);

    const response = await request(app).get("/");

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      code: "INTERNAL_ERROR",
      errorMessage: "Internal server error",
    });
    expect(JSON.stringify(response.body)).not.toContain("ER_SECRET");
  });

  it("passes the same rejected error to next exactly once", async () => {
    const error = new Error("failure");
    const next = jest.fn();
    asyncHandler(() => Promise.reject(error))(
      {} as Request,
      {} as Response,
      next,
    );
    await new Promise(setImmediate);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(error);
  });

  it("does not call next when the handler resolves", async () => {
    const next = jest.fn();
    asyncHandler(() => Promise.resolve())({} as Request, {} as Response, next);
    await new Promise(setImmediate);
    expect(next).not.toHaveBeenCalled();
  });

  it.each([undefined, { item: "chair", count: 2 }])(
    "preserves HttpError status, code and params %j",
    async (params) => {
      const app = express();
      app.get(
        "/",
        asyncHandler(async () => {
          throw new HttpError(409, "ITEM_UNAVAILABLE", "Unavailable", params);
        }),
      );
      app.use(errorMiddleware);
      const response = await request(app).get("/");
      expect(response.status).toBe(409);
      expect(response.body).toEqual({
        code: "ITEM_UNAVAILABLE",
        errorMessage: "Unavailable",
        ...(params && { params }),
      });
    },
  );

  it("allows an AuthenticatedRequest handler to respond without entering error middleware", async () => {
    const app = express();
    const errors = jest.fn();
    app.get(
      "/",
      asyncHandler(async (req: AuthenticatedRequest, res) => {
        await Promise.resolve();
        res.json({ user: req.user ?? null });
      }),
    );
    app.use(
      (error: unknown, req: Request, res: Response, next: NextFunction) => {
        errors(error);
        errorMiddleware(error, req, res, next);
      },
    );
    const response = await request(app).get("/");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ user: null });
    expect(errors).not.toHaveBeenCalled();
  });

  it("lets next() continue to the next route", async () => {
    const app = express();
    app.get(
      "/",
      asyncHandler(async (_req, _res, next) => {
        await Promise.resolve();
        next();
      }),
    );
    app.get("/", (_req, res) => {
      res.json({ continued: true });
    });
    app.use(errorMiddleware);
    const response = await request(app).get("/");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ continued: true });
  });
});

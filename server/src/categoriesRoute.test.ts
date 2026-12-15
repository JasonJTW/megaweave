import express from "express";
import { request } from "./testUtils/testApi";
import categoriesRouter from "./categories";
import dbPool from "./utils/db";
import { errorMiddleware } from "./utils/errorHandler";

jest.mock("./utils/db", () => ({ query: jest.fn() }));

describe("GET /api/categories", () => {
  it("forwards a database rejection to the sanitized error response", async () => {
    (dbPool.query as jest.Mock).mockRejectedValueOnce(
      new Error("ER_SECRET database failure"),
    );
    const app = express();
    app.use("/api/categories", categoriesRouter);
    app.use(errorMiddleware);

    const response = await request(app).get("/api/categories");

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      code: "INTERNAL_ERROR",
      errorMessage: "Internal server error",
    });
  });
});

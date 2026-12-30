/**
 * GET /api/lalamove/service-types 不需登入：Lalamove market info 一律走 30 分鐘快取，
 * 呼叫者不能用 ?refresh=true 繞過快取，讓匿名請求打到 Lalamove。
 * 走 createApp() 的完整 middleware 鏈。
 */
import type { Express } from "express";
import { request } from "./testUtils/testApi";

const retrieveMarket = jest.fn();

jest.mock("@lalamove/lalamove-js", () => ({
  ...jest.requireActual("@lalamove/lalamove-js"),
  ClientModule: jest.fn().mockImplementation(() => ({
    Market: { retrieve: retrieveMarket },
  })),
}));

const errorLines: object[] = [];
jest.mock("pino", () => {
  const pino = () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: (line: object) => errorLines.push(line),
  });
  return Object.assign(pino, {
    stdTimeFunctions: {},
    destination: jest.fn(),
    multistream: jest.fn(),
  });
});

describe("GET /api/lalamove/service-types", () => {
  let app: Express;

  beforeAll(async () => {
    process.env.GOOGLE_CLIENT_ID =
      process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
    process.env.LALAMOVE_API_KEY = "test-key";
    process.env.LALAMOVE_API_SECRET = "test-secret";
    retrieveMarket.mockResolvedValue({
      cities: [{ id: "TW_TPE", name: "台北" }],
    });
    const { createApp } = await import("./app");
    app = createApp({ corsOrigins: [], enableHttps: false });
  });

  beforeEach(() => {
    retrieveMarket.mockClear();
    errorLines.length = 0;
  });

  it("logs no value of a provider answer that was thrown as it is", async () => {
    retrieveMarket.mockRejectedValueOnce({
      errors: [{ message: "Unknown address: Secret Street 1" }],
    });

    const res = await request(app).get("/api/lalamove/service-types");

    expect(res.status).toBe(502);
    expect(errorLines).toHaveLength(1);
    expect(JSON.stringify([errorLines, res.body])).not.toContain("Secret");
  });

  it("answers 502 when Lalamove fails, and logs the reason once", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation();
    retrieveMarket.mockRejectedValueOnce(new Error("market is closed"));

    const res = await request(app).get("/api/lalamove/service-types");

    expect(res.status).toBe(502);
    expect(res.body.code).toBe("DELIVERY_PROVIDER_ERROR");
    expect(JSON.stringify(res.body)).not.toContain("closed");
    expect(errorLines).toEqual([
      expect.objectContaining({
        errorCode: "DELIVERY_PROVIDER_ERROR",
        error: expect.stringContaining("Error: market is closed"),
        fingerprint: expect.any(String),
      }),
    ]);
    //* Without Redis in this test, the rate limiter complains on the console
    expect(consoleError).not.toHaveBeenCalledWith(
      expect.stringContaining("Lalamove"),
      expect.anything(),
    );
    consoleError.mockRestore();
  });

  it("serves the cached market info even when the caller asks for refresh=true", async () => {
    const first = await request(app).get("/api/lalamove/service-types");
    const second = await request(app).get(
      "/api/lalamove/service-types?refresh=true",
    );

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.cities).toEqual([{ id: "TW_TPE", name: "台北" }]);
    expect(retrieveMarket).toHaveBeenCalledTimes(1);
  });
});

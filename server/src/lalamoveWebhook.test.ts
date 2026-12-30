import { invokeHandler } from "./testUtils/invokeHandler";
import crypto from "crypto";
import { Request, Response, RequestHandler } from "express";
import lalamoveRouter, { getWebhookEventTime } from "./lalamove";
import dbPool from "./utils/db";
import { verifyLalamoveWebhookSignature } from "./services/lalamove";
import { adoptLalamoveOrder } from "./services/deliveryRecovery";
import { transitionDeliveryOrder } from "./services/delivery";
import { reportFailure } from "./utils/failureReporter";

jest.mock("./utils/db", () => ({
  query: jest.fn(),
  execute: jest.fn(),
}));

jest.mock("./queue/queues", () => ({
  enqueueDeliveryRefund: jest.fn().mockResolvedValue(undefined),
}));

//* 守衛、稽核與退款在 DeliveryOrder module（delivery.db.test.ts）；這裡驗 webhook 怎麼交給它、怎麼推播
jest.mock("./services/delivery", () => ({
  ...jest.requireActual("./services/delivery"),
  transitionDeliveryOrder: jest.fn(),
}));

jest.mock("./services/deliveryRecovery", () => ({
  adoptLalamoveOrder: jest
    .fn()
    .mockResolvedValue({ result: "ADOPTED", deliveryOrderId: 7 }),
}));

jest.mock("./utils/failureReporter", () => ({ reportFailure: jest.fn() }));

jest.mock("./middleware/auth", () => ({
  requireAuth: (_req: Request, _res: Response, next: () => void) => next(),
}));

const SECRET = "test-secret";
const NOW = 1_700_000_000_000;

function sign(rawBody: string, timestamp: string, secret = SECRET): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}\r\nPOST\r\n/api/lalamove/webhook\r\n\r\n${rawBody}`)
    .digest("hex");
}

describe("verifyLalamoveWebhookSignature", () => {
  const originalEnv = { ...process.env };
  const body = JSON.stringify({ eventType: "ORDER_STATUS_CHANGED" });
  const ts = String(NOW);

  beforeEach(() => {
    process.env.LALAMOVE_API_SECRET = SECRET;
    process.env.NODE_ENV = "test";
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  it("accepts a valid signature over the raw body", () => {
    expect(verifyLalamoveWebhookSignature(body, sign(body, ts), ts, NOW)).toBe(
      true,
    );
  });

  it("accepts t=...,v1=... header format", () => {
    const header = `t=${ts},v1=${sign(body, ts)}`;
    expect(verifyLalamoveWebhookSignature(body, header, undefined, NOW)).toBe(
      true,
    );
  });

  it("rejects a tampered body", () => {
    expect(
      verifyLalamoveWebhookSignature(`${body} `, sign(body, ts), ts, NOW),
    ).toBe(false);
  });

  it("rejects a signature made with a different secret", () => {
    expect(
      verifyLalamoveWebhookSignature(body, sign(body, ts, "other"), ts, NOW),
    ).toBe(false);
  });

  it("rejects a missing signature", () => {
    expect(verifyLalamoveWebhookSignature(body, undefined, ts, NOW)).toBe(
      false,
    );
  });

  it("rejects a signature of different length without throwing", () => {
    expect(verifyLalamoveWebhookSignature(body, "abc", ts, NOW)).toBe(false);
  });

  it("rejects stale timestamps (replay)", () => {
    const old = String(NOW - 10 * 60 * 1000);
    expect(
      verifyLalamoveWebhookSignature(body, sign(body, old), old, NOW),
    ).toBe(false);
  });

  it("rejects a non-numeric timestamp", () => {
    expect(
      verifyLalamoveWebhookSignature(body, sign(body, "x"), "x", NOW),
    ).toBe(false);
  });

  it("allows missing secret outside production", () => {
    delete process.env.LALAMOVE_API_SECRET;
    process.env.NODE_ENV = "development";
    expect(
      verifyLalamoveWebhookSignature(body, undefined, undefined, NOW),
    ).toBe(true);
  });

  it("rejects missing secret in production", () => {
    delete process.env.LALAMOVE_API_SECRET;
    process.env.NODE_ENV = "production";
    expect(
      verifyLalamoveWebhookSignature(body, undefined, undefined, NOW),
    ).toBe(false);
  });
});

describe("POST /webhook handler", () => {
  const originalEnv = { ...process.env };
  const layers = (
    lalamoveRouter as unknown as {
      stack: {
        route?: {
          path: string;
          methods: Record<string, boolean>;
          stack: { handle: RequestHandler }[];
        };
      }[];
    }
  ).stack;
  const handler = layers.find(
    (l) => l.route?.path === "/webhook" && l.route.methods.post,
  )!.route!.stack[0].handle;

  function mockRes() {
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      locals: {},
    };
    return res as unknown as Response & typeof res;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.LALAMOVE_API_SECRET = SECRET;
    process.env.NODE_ENV = "test";
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  function makeReq(raw: string, headers: Record<string, string> = {}) {
    return {
      body: Buffer.from(raw),
      headers,
      app: { get: jest.fn() },
    } as unknown as Request;
  }

  it("returns 401 and does not touch DB when signature is invalid", async () => {
    const raw = JSON.stringify({
      eventType: "ORDER_STATUS_CHANGED",
      data: { order: { orderId: "O1", status: "COMPLETED" } },
    });
    const res = mockRes();
    await invokeHandler(
      handler,
      makeReq(raw, {
        "x-llm-signature": "bad",
        "x-llm-timestamp": String(Date.now()),
      }),
      res,
      jest.fn(),
    );
    expect(res.status).toHaveBeenCalledWith(401);
    expect(dbPool.query).not.toHaveBeenCalled();
    expect(dbPool.execute).not.toHaveBeenCalled();
  });

  it("returns 401 when signature header is missing", async () => {
    const res = mockRes();
    await invokeHandler(handler, makeReq("{}"), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it("returns 401 in production when secret is not configured", async () => {
    delete process.env.LALAMOVE_API_SECRET;
    process.env.NODE_ENV = "production";
    const res = mockRes();
    await invokeHandler(handler, makeReq("{}"), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it("returns 400 when body was not parsed as raw Buffer", async () => {
    const res = mockRes();
    const req = {
      body: { eventType: "X" },
      headers: {},
      app: { get: jest.fn() },
    } as unknown as Request;
    await invokeHandler(handler, req, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("returns 400 for invalid JSON", async () => {
    const res = mockRes();
    await invokeHandler(handler, makeReq("not-json"), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("logs neither the driver's phone and position nor the stops of an order", async () => {
    (dbPool.query as jest.Mock).mockResolvedValue([[]]);
    const raw = JSON.stringify({
      eventType: "DRIVER_ASSIGNED",
      data: {
        order: {
          orderId: "O1",
          status: "ON_GOING",
          quotationId: "Q1",
          stops: [{ address: "secret-address" }],
        },
        driver: {
          driverId: "D1",
          name: "secret-name",
          phone: "secret-phone",
          coordinates: { lat: "25.0123", lng: "121.5123" },
        },
        location: { lat: "25.0123", lng: "121.5123" },
      },
    });
    const ts = String(Date.now());
    await invokeHandler(
      handler,
      makeReq(raw, { "x-llm-signature": sign(raw, ts), "x-llm-timestamp": ts }),
      mockRes(),
      jest.fn(),
    );

    const logged = JSON.stringify([
      (console.log as jest.Mock).mock.calls,
      (console.warn as jest.Mock).mock.calls,
    ]);
    expect(logged).toContain("eventType=DRIVER_ASSIGNED orderId=O1");
    expect(logged).not.toMatch(/secret|25\.0123|121\.5123/);
  });

  it("accepts a correctly signed webhook (raw body) and responds 200", async () => {
    const raw = JSON.stringify({ eventType: "UNKNOWN_EVENT", data: {} });
    const ts = String(Date.now());
    const res = mockRes();
    await invokeHandler(
      handler,
      makeReq(raw, { "x-llm-signature": sign(raw, ts), "x-llm-timestamp": ts }),
      res,
      jest.fn(),
    );
    expect(res.status).not.toHaveBeenCalledWith(401);
    expect(res.status).not.toHaveBeenCalledWith(400);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(reportFailure).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  describe("a correctly signed payload of an unexpected shape", () => {
    function signedReq(body: unknown) {
      const raw = JSON.stringify(body);
      const ts = String(Date.now());
      const emit = jest.fn();
      const req = makeReq(raw, {
        "x-llm-signature": sign(raw, ts),
        "x-llm-timestamp": ts,
      });
      (req.app.get as jest.Mock).mockReturnValue({
        to: jest.fn().mockReturnValue({ emit }),
      });
      return { req, emit };
    }

    async function expectIgnoredWithAlert(body: unknown) {
      const { req, emit } = signedReq(body);
      const res = mockRes();
      await invokeHandler(handler, req, res, jest.fn());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ received: true });
      expect(dbPool.query).not.toHaveBeenCalled();
      expect(dbPool.execute).not.toHaveBeenCalled();
      expect(transitionDeliveryOrder).not.toHaveBeenCalled();
      expect(adoptLalamoveOrder).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
      const warnings = (console.warn as jest.Mock).mock.calls.filter((args) =>
        String(args[0]).includes("Unexpected payload"),
      );
      expect(warnings).toHaveLength(1);
      expect(reportFailure).toHaveBeenCalledTimes(1);
      const [event, , context] = (reportFailure as jest.Mock).mock.calls[0];
      expect(event).toBe("LALAMOVE_WEBHOOK_INVALID_PAYLOAD");
      return {
        warning: warnings[0],
        context: context as Record<string, unknown>,
      };
    }

    it("ORDER_STATUS_CHANGED without data.order.orderId: alerts and leaves the order alone", async () => {
      const { warning, context } = await expectIgnoredWithAlert({
        eventType: "ORDER_STATUS_CHANGED",
        eventId: "E5",
        data: {
          order: { status: "PICKED_UP" },
          driver: { name: "Driver Wang", phone: "+886912345678" },
        },
      });

      expect(JSON.stringify(warning)).toContain("ORDER_STATUS_CHANGED");
      expect(context).toMatchObject({
        eventType: "ORDER_STATUS_CHANGED",
        eventId: "E5",
      });
      expect(JSON.stringify(context.issues)).toContain("data.order.orderId");
      expect(context).not.toHaveProperty("data");
      expect(context).not.toHaveProperty("payload");
      expect(JSON.stringify(context)).not.toContain("+886912345678");
      expect(JSON.stringify(context)).not.toContain("Driver Wang");
      expect(JSON.stringify(context)).not.toContain("PICKED_UP");
    });

    it("a numeric order status", async () => {
      const { context } = await expectIgnoredWithAlert({
        eventType: "ORDER_STATUS_CHANGED",
        data: { order: { orderId: "O1", status: 123 } },
      });
      expect(JSON.stringify(context.issues)).toContain("data.order.status");
    });

    it("a missing eventType", async () => {
      await expectIgnoredWithAlert({
        data: { order: { orderId: "O1", status: "PICKED_UP" } },
      });
    });

    it("data that is not an object", async () => {
      await expectIgnoredWithAlert({
        eventType: "ORDER_STATUS_CHANGED",
        data: "x",
      });
    });

    it("DRIVER_LOCATION_UPDATED without an orderId: does not broadcast the location", async () => {
      await expectIgnoredWithAlert({
        eventType: "DRIVER_LOCATION_UPDATED",
        data: { location: { lat: "25.03", lng: "121.56" } },
      });
    });

    it("a wrong signature is still rejected first, without an alert", async () => {
      const raw = JSON.stringify({
        eventType: "ORDER_STATUS_CHANGED",
        data: "x",
      });
      const res = mockRes();
      await invokeHandler(
        handler,
        makeReq(raw, {
          "x-llm-signature": "bad",
          "x-llm-timestamp": String(Date.now()),
        }),
        res,
        jest.fn(),
      );
      expect(res.status).toHaveBeenCalledWith(401);
      expect(reportFailure).not.toHaveBeenCalled();
    });
  });

  it("broadcasts a driver location update for a known order", async () => {
    const raw = JSON.stringify({
      eventType: "DRIVER_LOCATION_UPDATED",
      data: {
        order: { orderId: "O1" },
        location: { lat: "25.03", lng: 121.56 },
      },
    });
    const ts = String(Date.now());
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    const req = makeReq(raw, {
      "x-llm-signature": sign(raw, ts),
      "x-llm-timestamp": ts,
    });
    (req.app.get as jest.Mock).mockReturnValue({ to });
    const res = mockRes();
    await invokeHandler(handler, req, res, jest.fn());

    expect(to).toHaveBeenCalledWith("delivery_O1");
    expect(emit).toHaveBeenCalledWith(
      "delivery_update",
      expect.objectContaining({
        orderId: "O1",
        coordinates: { lat: "25.03", lng: 121.56 },
      }),
    );
    expect(dbPool.query).not.toHaveBeenCalled();
    expect(reportFailure).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("stores the payload with fields the schema does not list", async () => {
    (dbPool.query as jest.Mock).mockResolvedValueOnce([[{ id: 7 }]]);
    transition.mockResolvedValueOnce({
      applied: true,
      deliveryOrderId: 7,
      lalamoveOrderId: "O1",
    });
    const raw = JSON.stringify({
      eventType: "ORDER_STATUS_CHANGED",
      eventId: "E3",
      market: "TW",
      data: {
        order: {
          orderId: "O1",
          status: "PICKED_UP",
          previousStatus: "ON_GOING",
        },
        updatedAt: "2026-10-15T08:00:00.000Z",
      },
    });
    const ts = String(Date.now());
    await invokeHandler(
      handler,
      makeReq(raw, { "x-llm-signature": sign(raw, ts), "x-llm-timestamp": ts }),
      mockRes(),
      jest.fn(),
    );

    expect(transition).toHaveBeenCalledWith(
      dbPool,
      { lalamoveOrderId: "O1" },
      "PICKED_UP",
      expect.objectContaining({ payload: JSON.parse(raw) }),
    );
    expect(reportFailure).not.toHaveBeenCalled();
  });

  //* 司機欄位寫進 DB 的結果在 lalamoveWebhook.db.test.ts（真的 MySQL）；這裡只驗 null 與壞座標不會擋下狀態轉移
  it("applies the status of an event whose optional fields are null", async () => {
    (dbPool.query as jest.Mock).mockResolvedValue([[{ id: 7 }]]);
    transition.mockResolvedValueOnce({
      applied: true,
      deliveryOrderId: 7,
      lalamoveOrderId: "O1",
    });
    const raw = JSON.stringify({
      eventType: "ORDER_STATUS_CHANGED",
      eventId: null,
      timestamp: null,
      data: {
        order: {
          orderId: "O1",
          status: "ON_GOING",
          quotationId: null,
          shareLink: null,
        },
        driver: { name: null, phone: null, plateNumber: null },
        location: null,
      },
    });
    const ts = String(Date.now());
    const res = mockRes();
    await invokeHandler(
      handler,
      makeReq(raw, { "x-llm-signature": sign(raw, ts), "x-llm-timestamp": ts }),
      res,
      jest.fn(),
    );

    expect(transition).toHaveBeenCalledWith(
      dbPool,
      { lalamoveOrderId: "O1" },
      "ON_GOING",
      expect.objectContaining({ eventId: null }),
    );
    expect(reportFailure).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("applies the status of an event whose location is malformed, leaving the location out", async () => {
    (dbPool.query as jest.Mock).mockResolvedValueOnce([[{ id: 7 }]]);
    transition.mockResolvedValueOnce({
      applied: true,
      deliveryOrderId: 7,
      lalamoveOrderId: "O1",
    });
    const raw = JSON.stringify({
      eventType: "ORDER_STATUS_CHANGED",
      data: {
        order: { orderId: "O1", status: "PICKED_UP" },
        location: { lat: "25.03" },
      },
    });
    const ts = String(Date.now());
    const emit = jest.fn();
    const req = makeReq(raw, {
      "x-llm-signature": sign(raw, ts),
      "x-llm-timestamp": ts,
    });
    (req.app.get as jest.Mock).mockReturnValue({
      to: jest.fn().mockReturnValue({ emit }),
    });
    await invokeHandler(handler, req, mockRes(), jest.fn());

    expect(transition).toHaveBeenCalledWith(
      dbPool,
      { lalamoveOrderId: "O1" },
      "PICKED_UP",
      expect.anything(),
    );
    expect(reportFailure).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(
      "delivery_update",
      expect.not.objectContaining({ coordinates: expect.anything() }),
    );
  });

  function signedStatusReq(
    status: string,
    updatedAt = "2026-10-15T08:00:00.000Z",
  ) {
    const raw = JSON.stringify({
      eventType: "ORDER_STATUS_CHANGED",
      eventId: "E1",
      data: { order: { orderId: "O1", status }, updatedAt },
    });
    const ts = String(Date.now());
    const emit = jest.fn();
    const req = makeReq(raw, {
      "x-llm-signature": sign(raw, ts),
      "x-llm-timestamp": ts,
    });
    (req.app.get as jest.Mock).mockReturnValue({
      to: jest.fn().mockReturnValue({ emit }),
    });
    return { req, emit };
  }

  const transition = transitionDeliveryOrder as jest.Mock;

  it("hands the status to the DeliveryOrder module with the event time and id, then broadcasts it", async () => {
    (dbPool.query as jest.Mock).mockResolvedValueOnce([[{ id: 7 }]]); // SELECT id
    transition.mockResolvedValueOnce({
      applied: true,
      deliveryOrderId: 7,
      lalamoveOrderId: "O1",
    });
    const { req, emit } = signedStatusReq("PICKED_UP");
    const res = mockRes();
    await invokeHandler(handler, req, res, jest.fn());

    expect(transition).toHaveBeenCalledWith(
      dbPool,
      { lalamoveOrderId: "O1" },
      "PICKED_UP",
      {
        source: "lalamove_webhook",
        eventTime: new Date("2026-10-15T08:00:00.000Z"),
        eventId: "E1",
        payload: expect.objectContaining({ eventId: "E1" }),
        failureReason: null,
      },
    );
    expect(emit).toHaveBeenCalledWith(
      "delivery_update",
      expect.objectContaining({ status: "PICKED_UP" }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("REJECTED: maps to FAILED with the Lalamove failure reason", async () => {
    (dbPool.query as jest.Mock).mockResolvedValueOnce([[{ id: 7 }]]);
    transition.mockResolvedValueOnce({
      applied: true,
      deliveryOrderId: 7,
      lalamoveOrderId: "O1",
    });
    const { req } = signedStatusReq("REJECTED");
    await invokeHandler(handler, req, mockRes(), jest.fn());

    expect(transition).toHaveBeenCalledWith(
      dbPool,
      { lalamoveOrderId: "O1" },
      "FAILED",
      expect.objectContaining({ failureReason: "LALAMOVE_REJECTED" }),
    );
  });

  it("ORDER_CREATED for an unknown orderId adopts it by quotationId, then applies the status", async () => {
    (dbPool.query as jest.Mock)
      .mockResolvedValueOnce([[]]) // SELECT by lalamove_order_id → unknown
      .mockResolvedValueOnce([[{ id: 7 }]]) // re-SELECT after adoption
      .mockResolvedValueOnce([{ affectedRows: 0 }]); // ASSIGNING_DRIVER already set by adoption
    const raw = JSON.stringify({
      eventType: "ORDER_CREATED",
      eventId: "E2",
      data: {
        order: {
          orderId: "O9",
          quotationId: "Q9",
          status: "ASSIGNING_DRIVER",
          shareLink: "https://s",
        },
        updatedAt: "2026-10-15T08:00:00.000Z",
      },
    });
    const ts = String(Date.now());
    const res = mockRes();
    await invokeHandler(
      handler,
      makeReq(raw, { "x-llm-signature": sign(raw, ts), "x-llm-timestamp": ts }),
      res,
      jest.fn(),
    );

    expect(adoptLalamoveOrder).toHaveBeenCalledWith(
      dbPool,
      expect.any(Function),
      {
        lalamoveOrderId: "O9",
        quotationId: "Q9",
        shareLink: "https://s",
      },
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("does not try adoption for a known orderId", async () => {
    (dbPool.query as jest.Mock)
      .mockResolvedValueOnce([[{ id: 7 }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{}]);
    const { req } = signedStatusReq("PICKED_UP");
    await invokeHandler(handler, req, mockRes(), jest.fn());
    expect(adoptLalamoveOrder).not.toHaveBeenCalled();
  });

  it("leaves the status out of the broadcast when the module did not apply it", async () => {
    (dbPool.query as jest.Mock).mockResolvedValueOnce([[{ id: 7 }]]); // SELECT id
    (transitionDeliveryOrder as jest.Mock).mockResolvedValueOnce({
      applied: false,
      deliveryOrderId: 7,
      lalamoveOrderId: "O1",
    });
    const { req, emit } = signedStatusReq("ON_GOING");
    const res = mockRes();
    await invokeHandler(handler, req, res, jest.fn());

    expect(emit.mock.calls[0][1]).not.toHaveProperty("status");
    expect(res.status).toHaveBeenCalledWith(200);
  });
});

describe("getWebhookEventTime", () => {
  const now = new Date("2026-10-15T00:00:00.000Z");

  it("prefers data.updatedAt (ISO string)", () => {
    expect(
      getWebhookEventTime(
        { timestamp: 1, data: { updatedAt: "2026-10-15T08:00:00.123Z" } },
        now,
      ),
    ).toEqual(new Date("2026-10-15T08:00:00.123Z"));
  });

  it("falls back to top-level timestamp in seconds or milliseconds", () => {
    expect(getWebhookEventTime({ timestamp: 1_792_000_000 }, now)).toEqual(
      new Date(1_792_000_000_000),
    );
    expect(getWebhookEventTime({ timestamp: "1792000000123" }, now)).toEqual(
      new Date(1_792_000_000_123),
    );
  });

  it("falls back to receive time when no usable timestamp", () => {
    expect(getWebhookEventTime({ data: { updatedAt: "garbage" } }, now)).toBe(
      now,
    );
  });
});

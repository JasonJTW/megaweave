/**
 * POST /api/lalamove/quotation 每次都打付費的 Lalamove API，未登入不能呼叫（成本／濫用向量）。
 * 走 createApp() 的完整 middleware 鏈，401 來自真正的 requireAuth。
 */
import type { Express } from "express";
import { request } from "./testUtils/testApi";
import { authenticateRequest } from "./session";
import { requestLalamoveQuotation } from "./services/lalamove";
import { issueQuotes } from "./services/issuedQuotes";
import { ALL_SUPPORTED_SERVICE_TYPES } from "./lalamove";

jest.mock("./session", () => ({
  ...jest.requireActual("./session"),
  authenticateRequest: jest.fn(),
}));

jest.mock("./services/lalamove", () => ({
  ...jest.requireActual("./services/lalamove"),
  requestLalamoveQuotation: jest.fn(),
}));

jest.mock("./services/issuedQuotes", () => ({
  ...jest.requireActual("./services/issuedQuotes"),
  issueQuotes: jest.fn(),
}));

const STOPS = [
  {
    coordinates: { lat: "25.03", lng: "121.56" },
    address: "台北市信義區市府路1號",
  },
  {
    coordinates: { lat: "25.05", lng: "121.58" },
    address: "台北市松山區八德路四段1號",
  },
];

describe("POST /api/lalamove/quotation", () => {
  let app: Express;

  beforeAll(async () => {
    process.env.GOOGLE_CLIENT_ID =
      process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
    const { createApp } = await import("./app");
    app = createApp({ corsOrigins: [], enableHttps: false });
  });

  beforeEach(() => {
    jest.mocked(authenticateRequest).mockReset().mockResolvedValue(null);
    jest.mocked(requestLalamoveQuotation).mockReset();
    jest
      .mocked(issueQuotes)
      .mockReset()
      .mockImplementation(async (_userId, quotations) => quotations);
  });

  it("rejects a request without a session with 401 UNAUTHENTICATED and never calls Lalamove", async () => {
    const res = await request(app)
      .post("/api/lalamove/quotation")
      .send({ serviceTypes: ["MOTORCYCLE"], stops: STOPS });

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("UNAUTHENTICATED");
    expect(requestLalamoveQuotation).not.toHaveBeenCalled();
  });

  const signIn = (userId = 7) =>
    jest.mocked(authenticateRequest).mockResolvedValue({
      userId,
      role: "user",
      username: "alice",
      email: "alice@example.com",
      public_id: "123e4567-e89b-42d3-a456-426614174000",
      joined_at: new Date("2025-01-01"),
    });

  it("quotes for a signed-in user", async () => {
    signIn();
    jest.mocked(requestLalamoveQuotation).mockResolvedValue({
      quotationId: "Q1",
    } as Awaited<ReturnType<typeof requestLalamoveQuotation>>);

    const res = await request(app)
      .post("/api/lalamove/quotation")
      .set("Cookie", "session=abc")
      .send({ serviceTypes: ["MOTORCYCLE"], stops: STOPS });

    expect(res.status).toBe(200);
    expect(res.body.primary).toMatchObject({
      quotationId: "Q1",
      serviceName: "MOTORCYCLE",
    });
    expect(requestLalamoveQuotation).toHaveBeenCalledTimes(1);
    //* 結帳只認發給這位使用者的報價
    expect(issueQuotes).toHaveBeenCalledWith(7, [
      expect.objectContaining({ quotationId: "Q1" }),
    ]);
  });

  it.each([
    [
      "Lalamove refuses to quote",
      requestLalamoveQuotation,
      502,
      "DELIVERY_PROVIDER_ERROR",
    ],
    ["the quote can't be saved", issueQuotes, 500, "INTERNAL_ERROR"],
  ])("gives out no quote when %s", async (_name, step, status, code) => {
    signIn();
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.mocked(requestLalamoveQuotation).mockResolvedValue({
      quotationId: "Q1",
    } as Awaited<ReturnType<typeof requestLalamoveQuotation>>);
    (step as jest.Mock).mockRejectedValue(new Error("down"));

    const res = await request(app)
      .post("/api/lalamove/quotation")
      .set("Cookie", "session=abc")
      .send({ serviceTypes: ["MOTORCYCLE"], stops: STOPS });

    expect(res.status).toBe(status);
    expect(res.body).toMatchObject({ code });
    expect(res.body).not.toHaveProperty("quotations");
  });

  it("leaves out a quotation that checkout would refuse", async () => {
    signIn();
    jest
      .mocked(requestLalamoveQuotation)
      .mockImplementation(
        async ({ serviceType }) =>
          ({ quotationId: `Q-${serviceType}` }) as Awaited<
            ReturnType<typeof requestLalamoveQuotation>
          >,
      );
    jest
      .mocked(issueQuotes)
      .mockImplementation(async (_userId, quotations) => quotations.slice(1));

    const res = await request(app)
      .post("/api/lalamove/quotation")
      .set("Cookie", "session=abc")
      .send({ serviceTypes: ["MOTORCYCLE", "VAN"], stops: STOPS });

    expect(res.status).toBe(200);
    expect(res.body.quotations).toEqual([
      expect.objectContaining({ quotationId: "Q-VAN" }),
    ]);
    expect(res.body.primary.quotationId).toBe("Q-VAN");
  });

  it("quotes the other vehicles when Lalamove fails to quote one", async () => {
    signIn();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest
      .mocked(requestLalamoveQuotation)
      .mockImplementation(async ({ serviceType }) => {
        if (serviceType === "MOTORCYCLE") throw new Error("no expiry");
        return { quotationId: `Q-${serviceType}` } as Awaited<
          ReturnType<typeof requestLalamoveQuotation>
        >;
      });

    const res = await request(app)
      .post("/api/lalamove/quotation")
      .set("Cookie", "session=abc")
      .send({ serviceTypes: ["MOTORCYCLE", "VAN"], stops: STOPS });

    expect(res.status).toBe(200);
    expect(res.body.quotations).toEqual([
      expect.objectContaining({ quotationId: "Q-VAN", serviceName: "VAN" }),
    ]);
  });

  it("quotes every supported service type in one request", async () => {
    signIn();
    jest.mocked(requestLalamoveQuotation).mockResolvedValue({
      quotationId: "Q1",
    } as Awaited<ReturnType<typeof requestLalamoveQuotation>>);

    const res = await request(app)
      .post("/api/lalamove/quotation")
      .set("Cookie", "session=abc")
      .send({ serviceTypes: [...ALL_SUPPORTED_SERVICE_TYPES], stops: STOPS });

    expect(res.status).toBe(200);
    expect(requestLalamoveQuotation).toHaveBeenCalledTimes(
      ALL_SUPPORTED_SERVICE_TYPES.length,
    );
  });

  //* 每個 service type 都是一次付費的 Lalamove 呼叫：清單只能是支援的車型，不重複、不超過車型數
  it.each([
    ["an empty list", []],
    ["an unsupported type", ["MOTORCYCLE", "HELICOPTER"]],
    ["a non-string entry", [42]],
    ["a duplicated type", ["MOTORCYCLE", "MOTORCYCLE"]],
    [
      "more entries than supported types",
      [...ALL_SUPPORTED_SERVICE_TYPES, "MOTORCYCLE"],
    ],
    ["a string instead of a list", "MOTORCYCLE"],
  ])(
    "rejects serviceTypes with %s as 400 INVALID_REQUEST and never calls Lalamove",
    async (_label, serviceTypes) => {
      signIn();

      const res = await request(app)
        .post("/api/lalamove/quotation")
        .set("Cookie", "session=abc")
        .send({ serviceTypes, stops: STOPS });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_REQUEST");
      expect(requestLalamoveQuotation).not.toHaveBeenCalled();
    },
  );

  it("rejects an unsupported single serviceType as 400 INVALID_REQUEST", async () => {
    signIn();

    const res = await request(app)
      .post("/api/lalamove/quotation")
      .set("Cookie", "session=abc")
      .send({ serviceType: "HELICOPTER", stops: STOPS });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
    expect(requestLalamoveQuotation).not.toHaveBeenCalled();
  });

  it("rejects a scheduled delivery instead of quoting an immediate one", async () => {
    signIn();

    const res = await request(app)
      .post("/api/lalamove/quotation")
      .set("Cookie", "session=abc")
      .send({
        serviceTypes: ["MOTORCYCLE"],
        stops: STOPS,
        scheduleAt: "2099-01-01T10:00:00+08:00",
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
    expect(requestLalamoveQuotation).not.toHaveBeenCalled();
  });

  //* 報價的起訖點就是訂單的起訖點：缺座標時不能用預設座標代替
  it.each([
    ["no stops", undefined],
    ["one stop", [STOPS[0]]],
    ["more than two stops", [...STOPS, STOPS[0]]],
    ["50 stops", Array(50).fill(STOPS[0])],
    ["a stop without an address", [STOPS[0], { ...STOPS[1], address: " " }]],
    ["a stop without coordinates", [STOPS[0], { address: "A" }]],
    ["empty coordinates", [STOPS[0], { address: "A", coordinates: {} }]],
    [
      "a blank coordinate",
      [STOPS[0], { address: "A", coordinates: { lat: "", lng: "121.5" } }],
    ],
    [
      "a coordinate that is no number",
      [
        STOPS[0],
        { address: "A", coordinates: { lat: "25.0.1", lng: "121.5" } },
      ],
    ],
    [
      "a coordinate off the globe",
      [STOPS[0], { address: "A", coordinates: { lat: "95", lng: "121.5" } }],
    ],
  ])(
    "rejects %s as 400 INVALID_REQUEST and never calls Lalamove",
    async (_label, stops) => {
      signIn();

      const res = await request(app)
        .post("/api/lalamove/quotation")
        .set("Cookie", "session=abc")
        .send({ serviceTypes: ["MOTORCYCLE"], stops });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_REQUEST");
      expect(requestLalamoveQuotation).not.toHaveBeenCalled();
    },
  );

  describe("with the rate limits on", () => {
    //* 限流關著時不計數，所以前面的測試沒有留下次數
    beforeEach(() => {
      process.env.ENABLE_RATE_LIMIT_TEST = "true";
    });
    afterEach(() => {
      delete process.env.ENABLE_RATE_LIMIT_TEST;
    });

    it("refuses an account's 11th request in a minute with 429 RATE_LIMITED, and no other account's", async () => {
      jest.mocked(requestLalamoveQuotation).mockResolvedValue({
        quotationId: "Q1",
      } as Awaited<ReturnType<typeof requestLalamoveQuotation>>);
      const quote = () =>
        request(app)
          .post("/api/lalamove/quotation")
          .set("Cookie", "session=abc")
          .send({ serviceTypes: ["MOTORCYCLE"], stops: STOPS });

      signIn(7);
      const statuses: number[] = [];
      for (let i = 0; i < 10; i++) statuses.push((await quote()).status);
      const eleventh = await quote();

      expect(statuses).toEqual(Array(10).fill(200));
      expect(eleventh.status).toBe(429);
      expect(eleventh.body.code).toBe("RATE_LIMITED");
      expect(requestLalamoveQuotation).toHaveBeenCalledTimes(10);

      signIn(8);
      expect((await quote()).status).toBe(200);
    });
  });
});

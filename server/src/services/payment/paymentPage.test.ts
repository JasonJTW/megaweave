import {
  APP_RETURN_PAGE,
  appReturnUrl,
  readPaymentPage,
  savePaymentPage,
} from "./paymentPage";
import { createPaymentRouter } from "../../payments";
import type { PaymentService } from "./paymentService";
import type { PaymentSessionResult } from "./types";
import { errorMiddleware } from "../../utils/errorHandler";
import express, { type RequestHandler } from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";

const store = new Map<string, string>();
const set = jest.fn(async (key: string, value: string, _options?: unknown) => {
  store.set(key, value);
  return "OK";
});
jest.mock("../../utils/redis", () => ({
  getCacheRedisClient: () => ({
    set: (...args: [string, string, unknown]) => set(...args),
    get: async (key: string) => store.get(key) ?? null,
  }),
}));

jest.mock("../locationService", () => ({
  locationService: { findOrCreateLocation: async () => 1 },
}));

const session: PaymentSessionResult = {
  provider: "ECPAY_AIO",
  paymentMethod: "Credit",
  checkoutActionUrl: "https://payment-stage.ecpay.com.tw/x",
  formData: { MerchantTradeNo: "MW1" },
  htmlForm: '<form id="ecpay-checkout-form"></form>',
};
const checkoutBody = {
  postId: 9,
  serviceType: "MOTORCYCLE",
  quotationId: "Q1",
  feeTotal: 100,
  expiresAt: "2099-01-01T00:00:00Z",
  pickup: { fullAddress: "Pickup", lat: 25.03, lng: 121.56 },
  dropoff: { fullAddress: "Dropoff", lat: 25.01, lng: 121.46 },
  senderName: "A",
  senderPhone: "+886912345678",
  recipientName: "B",
  recipientPhone: "+886987654321",
};

const restore = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

describe("payment page", () => {
  const previous = {
    callback: process.env.ECPAY_RETURN_URL,
    result: process.env.ECPAY_ORDER_RESULT_URL,
  };
  const createCheckoutOrder = jest.fn(async (_input: unknown) => session);
  let server: Server;
  let base: string;

  beforeAll(async () => {
    // The website and the API on their own hosts, as in .env.example.
    process.env.ECPAY_RETURN_URL =
      "https://api.example.com/api/payments/ecpay/callback";
    process.env.ECPAY_ORDER_RESULT_URL = "https://www.example.com/delivery";
    const app = express();
    app.use(express.json());
    app.use(
      createPaymentRouter({
        paymentService: { createCheckoutOrder } as unknown as PaymentService,
        authMiddleware: ((req, _res, next) => {
          Object.assign(req, { user: { userId: 42 } });
          next();
        }) as RequestHandler,
      }),
    );
    app.use(errorMiddleware);
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    restore("ECPAY_RETURN_URL", previous.callback);
    restore("ECPAY_ORDER_RESULT_URL", previous.result);
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    store.clear();
    jest.clearAllMocks();
  });

  const checkout = async (body: object) =>
    (
      await fetch(`${base}/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json() as Promise<{ paymentPagePath?: string }>;

  it("keeps the form for ten minutes under an unguessable token", async () => {
    const token = await savePaymentPage(session);
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(set).toHaveBeenCalledWith(
      `payment_page:${token}`,
      session.htmlForm,
      {
        EX: 600,
      },
    );
    expect(await readPaymentPage(token)).toContain(session.htmlForm);
    expect(await savePaymentPage(session)).not.toBe(token);
  });

  it("gives an app checkout a page to open, and returns the browser to the app page", async () => {
    const { paymentPagePath } = await checkout({
      ...checkoutBody,
      channel: "app",
    });
    expect(createCheckoutOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 42,
        browserReturnUrl:
          "https://api.example.com/api/payments/ecpay/app-return",
      }),
    );

    const page = await fetch(
      base + paymentPagePath!.replace("/api/payments", ""),
    );
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    expect(await page.text()).toContain(session.htmlForm);
  });

  it("changes nothing for the website", async () => {
    expect(await checkout(checkoutBody)).toEqual({ success: true, session });
    expect(createCheckoutOrder).toHaveBeenCalledWith(
      expect.objectContaining({ browserReturnUrl: undefined }),
    );
    expect(set).not.toHaveBeenCalled();
  });

  it.each(["x".repeat(43), "short", "..%2Fsecret"])(
    "answers 404 for the token %s",
    async (token) => {
      expect((await fetch(`${base}/pay/${token}`)).status).toBe(404);
    },
  );

  it("shows the return page for both ways back, without echoing anything", async () => {
    const posted = await fetch(`${base}/ecpay/app-return`, {
      method: "POST",
      body: new URLSearchParams({ RtnMsg: "<script>alert(1)</script>" }),
    });
    expect(await posted.text()).toBe(APP_RETURN_PAGE);
    const back = await fetch(`${base}/ecpay/app-return?x=<script>`);
    expect(await back.text()).toBe(APP_RETURN_PAGE);
  });

  it("has no return page of its own while the API's public URL is not configured", () => {
    delete process.env.ECPAY_RETURN_URL;
    expect(appReturnUrl()).toBeUndefined();
  });
});

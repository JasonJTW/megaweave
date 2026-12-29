import { Job } from "bullmq";
import { Resend } from "resend";
import type { ReactElement } from "react";
import dbPool from "../../utils/db";
import { createEmailToken } from "../../services/emailOwnership";
import { getAppOrigin } from "../../utils/env";
import { getEmailTransport, processSendEmail, SendEmailJobData } from "./email";

jest.mock("../../utils/db");
jest.mock("../../services/emailOwnership", () => ({
  createEmailToken: jest.fn().mockResolvedValue("token-1"),
}));
jest.mock("resend");

// react-email's render() dynamically imports react-dom/server, which Jest's CJS runtime can't do
const { renderToStaticMarkup } = jest.requireActual("react-dom/server") as {
  renderToStaticMarkup: (element: ReactElement) => string;
};

const send = jest.fn();

function recipient(overrides: Record<string, unknown> = {}) {
  return {
    username: "Alice",
    email: "alice@example.com",
    locale: "zh-TW",
    ...overrides,
  };
}

function mockJob(data: SendEmailJobData, id = "email-job-1") {
  return {
    id,
    data,
    log: jest.fn().mockResolvedValue(undefined),
  } as unknown as Job<SendEmailJobData>;
}

async function sentEmail() {
  expect(send).toHaveBeenCalledTimes(1);
  const { to, subject, react } = send.mock.calls[0][0];
  return { to, subject, html: renderToStaticMarkup(react) };
}

const weaveApproved: SendEmailJobData = {
  template: "weave-status",
  recipientId: 42,
  action: "approved",
  actorName: "Bob",
  postTitle: "Rice cooker",
  weaveId: 7,
  items: [{ title: "Rice cooker", quantity: 2 }],
  recipientRole: "receiver",
  ctaUrl: "https://megaweaving.net/user?highlightWeaveId=7",
};

const deliveryRefunded: SendEmailJobData = {
  template: "delivery-notice",
  recipientId: 42,
  event: "REFUNDED",
  reason: "LALAMOVE_EXPIRED",
  merchantTradeNo: "MW123",
  amount: 150,
  ctaUrl:
    "https://megaweaving.net/delivery/payment-result?MerchantTradeNo=MW123",
};

describe("email worker", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.RESEND_API_KEY = "test-resend-key";
    delete process.env.EMAIL_TRANSPORT;
    send.mockResolvedValue({ data: { id: "email-1" }, error: null });
    (Resend as unknown as jest.Mock).mockImplementation(() => ({
      emails: { send },
    }));
  });

  it("sends a weave email in Chinese to a zh-TW recipient", async () => {
    (dbPool.execute as jest.Mock).mockResolvedValueOnce([[recipient()]]);

    await processSendEmail(mockJob(weaveApproved));

    const { to, subject, html } = await sentEmail();
    expect(to).toBe("alice@example.com");
    expect(subject).toBe("交織請求已同意");
    expect(html).toContain('lang="zh-TW"');
    expect(html).toContain("Bob 同意了您對「Rice cooker」的交織請求");
    expect(html).toContain("Alice 您好，");
    expect(html).toContain("收到的物品");
    expect(html).toContain("交織中");
    expect(html).toContain("查看交織 →");
  });

  it("sends a weave email in English to an en recipient", async () => {
    (dbPool.execute as jest.Mock).mockResolvedValueOnce([
      [recipient({ locale: "en" })],
    ]);

    await processSendEmail(mockJob(weaveApproved));

    const { subject, html } = await sentEmail();
    expect(subject).toBe("Weave Request Approved");
    expect(html).toContain('lang="en"');
    expect(html).toContain(
      "Bob approved your weave request for &quot;Rice cooker&quot;",
    );
    expect(html).toContain("Hi Alice,");
    expect(html).toContain("Items received");
    expect(html).toContain("Weaving");
    expect(html).not.toMatch(/[一-鿿]/);
  });

  it("falls back to Chinese when the recipient has no locale", async () => {
    (dbPool.execute as jest.Mock).mockResolvedValueOnce([
      [recipient({ locale: null })],
    ]);

    await processSendEmail(mockJob(weaveApproved));

    const { subject } = await sentEmail();
    expect(subject).toBe("交織請求已同意");
  });

  it.each([
    ["verify-email", "zh-TW", "請驗證您的信箱", "/verify-email?token=token-1"],
    [
      "verify-email",
      "en",
      "Please verify your email address",
      "/en/verify-email?token=token-1",
    ],
    ["reset-password", "zh-TW", "設定新密碼", "/reset-password#token=token-1"],
    [
      "reset-password",
      "en",
      "Set a new password",
      "/en/reset-password#token=token-1",
    ],
  ] as const)(
    "sends the %s link in %s",
    async (template, locale, title, path) => {
      (dbPool.execute as jest.Mock).mockResolvedValueOnce([
        [recipient({ locale })],
      ]);

      await processSendEmail(mockJob({ template, recipientId: 42 }));

      expect(createEmailToken).toHaveBeenCalledWith(42, template);
      const { to, subject, html } = await sentEmail();
      expect(to).toBe("alice@example.com");
      expect(subject).toBe(title);
      expect(html).toContain(`href="${getAppOrigin()}${path}"`);
      expect(html).toContain("alice@example.com");
    },
  );

  it("sends a retried verification email under a key of its own", async () => {
    (dbPool.execute as jest.Mock).mockResolvedValue([[recipient()]]);
    const job = mockJob({ template: "verify-email", recipientId: 42 });

    await processSendEmail(Object.assign(job, { attemptsMade: 0 }));
    await processSendEmail(Object.assign(job, { attemptsMade: 1 }));

    expect(send.mock.calls.map(([, options]) => options)).toEqual([
      { idempotencyKey: "email/email-job-1/0" },
      { idempotencyKey: "email/email-job-1/1" },
    ]);
  });

  it("titles the item list by the recipient's role in the weave", async () => {
    (dbPool.execute as jest.Mock).mockResolvedValueOnce([[recipient()]]);

    await processSendEmail(
      mockJob({ ...weaveApproved, recipientRole: "giver" }),
    );

    const { html } = await sentEmail();
    expect(html).toContain("提供的物品");
    expect(html).not.toContain("收到的物品");
  });

  it("translates the all-items placeholder", async () => {
    (dbPool.execute as jest.Mock).mockResolvedValueOnce([
      [recipient({ locale: "en" })],
    ]);

    await processSendEmail(
      mockJob({ ...weaveApproved, items: [{ title: null, quantity: null }] }),
    );

    const { html } = await sentEmail();
    expect(html).toContain("All items");
  });

  it("sends a delivery notice in the recipient's language", async () => {
    (dbPool.execute as jest.Mock)
      .mockResolvedValueOnce([[recipient()]])
      .mockResolvedValueOnce([[recipient({ locale: "en" })]]);

    await processSendEmail(mockJob(deliveryRefunded));
    const zh = await sentEmail();
    expect(zh.subject).toBe("外送款項已全額退款");
    expect(zh.html).toContain(
      "由於沒有司機在時限內接單，外送訂單（MW123）的 NT$150 已退回原信用卡",
    );
    expect(zh.html).toContain("訂單編號");

    send.mockClear();
    await processSendEmail(mockJob(deliveryRefunded));
    const en = await sentEmail();
    expect(en.subject).toBe("Delivery payment refunded");
    expect(en.html).toContain(
      "No driver accepted your delivery in time, so your payment of NT$150 for order MW123",
    );
    expect(en.html).toContain("Order no.");
  });

  it("skips the email when the recipient has no email address", async () => {
    (dbPool.execute as jest.Mock).mockResolvedValueOnce([
      [recipient({ email: null })],
    ]);

    await processSendEmail(mockJob(weaveApproved));

    expect(send).not.toHaveBeenCalled();
  });

  it("skips jobs enqueued in the legacy pre-rendered shape", async () => {
    const legacy = {
      toEmail: "alice@example.com",
      title: "Weave Request Approved",
    };

    await processSendEmail(mockJob(legacy as unknown as SendEmailJobData));

    expect(dbPool.execute).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("fails the job when Resend rejects the email", async () => {
    (dbPool.execute as jest.Mock).mockResolvedValueOnce([[recipient()]]);
    send.mockResolvedValueOnce({
      data: null,
      error: { message: "rate limited" },
    });

    await expect(processSendEmail(mockJob(weaveApproved))).rejects.toThrow(
      "rate limited",
    );
  });

  it("reuses the idempotency key when retrying a job after a timeout", async () => {
    (dbPool.execute as jest.Mock).mockResolvedValue([[recipient()]]);
    send.mockRejectedValueOnce(new Error("Request timed out"));

    await expect(
      processSendEmail(mockJob(weaveApproved, "123")),
    ).rejects.toThrow("Request timed out");
    await processSendEmail(mockJob(weaveApproved, "123"));

    expect(send).toHaveBeenNthCalledWith(1, expect.any(Object), {
      idempotencyKey: "email/123",
    });
    expect(send).toHaveBeenNthCalledWith(2, expect.any(Object), {
      idempotencyKey: "email/123",
    });
  });

  it("uses different idempotency keys for separate jobs with the same email data", async () => {
    (dbPool.execute as jest.Mock).mockResolvedValue([[recipient()]]);

    await processSendEmail(mockJob(deliveryRefunded, "123"));
    await processSendEmail(mockJob(deliveryRefunded, "124"));

    expect(send).toHaveBeenNthCalledWith(1, expect.any(Object), {
      idempotencyKey: "email/123",
    });
    expect(send).toHaveBeenNthCalledWith(2, expect.any(Object), {
      idempotencyKey: "email/124",
    });
  });

  describe("EMAIL_TRANSPORT=log", () => {
    let consoleLog: jest.SpyInstance;

    beforeEach(() => {
      process.env.EMAIL_TRANSPORT = "log";
      consoleLog = jest
        .spyOn(console, "log")
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      delete process.env.EMAIL_TRANSPORT;
      consoleLog.mockRestore();
    });

    it("logs the recipient and subject instead of calling Resend", async () => {
      delete process.env.RESEND_API_KEY;
      (dbPool.execute as jest.Mock).mockResolvedValueOnce([
        [recipient({ locale: "en" })],
      ]);

      await processSendEmail(mockJob(weaveApproved));

      expect(Resend).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      const logged = consoleLog.mock.calls
        .map((args) => args.join(" "))
        .join("\n");
      expect(logged).toContain("alice@example.com");
      expect(logged).toContain("Weave Request Approved");
    });
  });
});

describe("getEmailTransport", () => {
  it("defaults to Resend when EMAIL_TRANSPORT is unset or blank", () => {
    expect(getEmailTransport({ NODE_ENV: "production" })).toBe("resend");
    expect(
      getEmailTransport({ NODE_ENV: "production", EMAIL_TRANSPORT: " " }),
    ).toBe("resend");
  });

  it("accepts log outside production", () => {
    expect(
      getEmailTransport({ NODE_ENV: "development", EMAIL_TRANSPORT: "log" }),
    ).toBe("log");
  });

  it("refuses log in production", () => {
    expect(() =>
      getEmailTransport({ NODE_ENV: "production", EMAIL_TRANSPORT: "log" }),
    ).toThrow("not allowed in production");
  });

  it("rejects an unknown transport", () => {
    expect(() => getEmailTransport({ EMAIL_TRANSPORT: "smtp" })).toThrow(
      'EMAIL_TRANSPORT must be "resend" or "log"',
    );
  });
});

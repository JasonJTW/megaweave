import { once } from "events";
import type { AddressInfo } from "net";
import express from "express";
import { z } from "zod";
import { request } from "../testUtils/testApi";
import { errorMiddleware } from "./errorHandler";
import { HttpError } from "./httpError";
import { assignRequestId, describeClient } from "./requestLog";
import { logLines as lines } from "../testUtils/logLines";

jest.mock(
  "pino",
  () =>
    jest.requireActual<typeof import("../testUtils/logLines")>(
      "../testUtils/logLines",
    ).pinoMock,
);

function appThatFailsWith(error: unknown) {
  const app = express();
  app.use(assignRequestId);
  app.get("/boom", (_req, _res, next) => next(error));
  app.use(errorMiddleware);
  return app;
}

/** Sends a body as it is, which the test client would refuse to build. */
async function fetchRaw(app: express.Express, path: string, body: string) {
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    return await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
  } finally {
    server.close();
  }
}

describe("a failed request", () => {
  beforeEach(() => {
    lines.length = 0;
  });

  it("answers with the id under which the log explains it", async () => {
    const res = await request(
      appThatFailsWith(
        new HttpError(401, "INVALID_SOCIAL_TOKEN", "Invalid", undefined, "why"),
      ),
    )
      .get("/boom")
      .set("User-Agent", "Mozilla/5.0 (iPhone) AppleWebKit/605 Line/14.0");

    expect(res.body).toEqual({
      code: "INVALID_SOCIAL_TOKEN",
      errorMessage: "Invalid",
      requestId: expect.stringMatching(/^[2-9A-HJKMNP-Z]{6}$/),
    });
    expect(lines).toEqual([
      {
        level: "warn",
        event: "request.rejected",
        requestId: res.body.requestId,
        method: "GET",
        path: "/boom",
        client: "iOS / LINE",
        status: 401,
        errorCode: "INVALID_SOCIAL_TOKEN",
        reason: "why",
      },
    ]);
  });

  it("logs an unexpected error with its stack, and tells the client nothing but the id", async () => {
    const res = await request(appThatFailsWith(new Error("db down"))).get(
      "/boom",
    );

    expect(res.body).toEqual({
      code: "INTERNAL_ERROR",
      errorMessage: "Internal server error",
      requestId: lines[0].requestId,
    });
    expect(lines[0]).toMatchObject({ level: "error", event: "request.failed" });
    expect(lines[0].error).toContain("db down");
  });

  it("keeps query strings, emails and typed values out of the log", async () => {
    const typed = z
      .object({ title: z.string() })
      .safeParse({ title: 1, secret: "typed-secret" });
    const duplicate = Object.assign(
      new Error("Duplicate entry 'someone@example.com' for key 'users.email'"),
      { code: "ER_DUP_ENTRY" },
    );

    await request(appThatFailsWith(typed.error)).get("/boom?token=url-secret");
    await request(appThatFailsWith(duplicate)).get("/boom");

    expect(lines).toHaveLength(2);
    expect(lines[0].reason).toBe("title: invalid_type");
    expect(JSON.stringify(lines)).not.toMatch(/secret|someone|example\.com/);
  });

  it("keeps a body that is not valid JSON out of the log, and answers 400", async () => {
    const app = express();
    app.use(assignRequestId, express.json(), errorMiddleware);
    const res = await fetchRaw(app, "/api/signin", '{"password":"typed-secret');

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: "INVALID_REQUEST",
      errorMessage: "The request could not be read",
      requestId: lines[0].requestId,
    });
    expect(lines).toEqual([
      expect.objectContaining({ level: "warn", reason: "entity.parse.failed" }),
    ]);
    expect(JSON.stringify(lines)).not.toContain("secret");
  });

  it("answers 400 to a path that can't be decoded, without repeating it", async () => {
    const app = express();
    app.use(assignRequestId);
    app.get("/api/posts/:id", (_req, res) => res.json({}));
    app.use(errorMiddleware);

    const res = await request(app).get("/api/posts/%E0%A4%A");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      code: "INVALID_REQUEST",
      errorMessage: "The request could not be read",
      requestId: lines[0].requestId,
    });
    expect(lines).toEqual([
      expect.objectContaining({
        level: "warn",
        event: "request.rejected",
        path: "/api/posts/:value",
        reason: "URIError",
      }),
    ]);
  });

  it("names the key of a duplicate, not the value", async () => {
    const duplicate = Object.assign(
      new Error("Duplicate entry '7-Bob's unit' for key 'org_units.name'"),
      { code: "ER_DUP_ENTRY" },
    );

    await request(appThatFailsWith(duplicate)).get("/boom");

    expect(lines[0].error).toContain(
      "Duplicate entry (withheld) for key 'org_units.name'",
    );
    expect(JSON.stringify(lines)).not.toContain("Bob");
  });

  it("does not blame the caller for another service's 4xx", async () => {
    const upstream = Object.assign(new Error("Incorrect API key"), {
      status: 401,
      type: "invalid_request_error",
    });

    const res = await request(appThatFailsWith(upstream)).get("/boom");

    expect(res.status).toBe(500);
    expect(lines[0]).toMatchObject({ level: "error", event: "request.failed" });
  });

  it("withholds what JSON.parse quotes from a form field", async () => {
    let failure: unknown;
    try {
      JSON.parse('{"title": typed-secret}');
    } catch (error) {
      failure = error;
    }

    await request(appThatFailsWith(failure)).get("/boom");

    expect(lines[0].error).toContain("SyntaxError: (message withheld)");
    expect(JSON.stringify(lines)).not.toContain("typed");
  });

  it("tells the same provider answer apart by what the request was doing", async () => {
    for (const doing of ["get quotation", "cancel order"]) {
      const error = new HttpError(
        502,
        "DELIVERY_PROVIDER_ERROR",
        `Failed to ${doing}`,
        undefined,
        undefined,
        { errors: [] },
      );
      await request(appThatFailsWith(error)).get("/boom");
    }

    expect(lines).toHaveLength(2);
    expect(lines[0].fingerprint).toEqual(expect.any(String));
    expect(lines[1].fingerprint).not.toBe(lines[0].fingerprint);
  });

  it("ends a half sent answer, and logs what the error is without its values", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation();
    const app = express();
    app.get("/half", (_req, res, next) => {
      res.write("half");
      next(
        Object.assign(new Error("Duplicate entry 'Bob' for key 'users.name'"), {
          code: "ER_DUP_ENTRY",
        }),
      );
    });
    app.use(errorMiddleware);

    await expect(request(app).get("/half")).rejects.toThrow();

    expect(lines).toEqual([
      expect.objectContaining({ level: "error", event: "request.failed" }),
    ]);
    expect(JSON.stringify(lines)).not.toContain("Bob");
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("does not log that a visitor is signed out", async () => {
    await request(
      appThatFailsWith(new HttpError(401, "UNAUTHENTICATED", "Sign in")),
    ).get("/boom");

    expect(lines).toEqual([]);
  });
});

describe("the logged path", () => {
  it.each([
    ["/api/posts/42/like", "/api/posts/42/like"],
    ["/api/payments/pay/9f2c4e7a1b?x=1", "/api/payments/pay/:value"],
    [
      "/api/posts/public/1b4e28ba-2fa1-11d2-883f-0016d3cca427",
      "/api/posts/public/:value",
    ],
    [
      "/api/payments/pay/abcdefghijklmnopqrstuvwxyz",
      "/api/payments/pay/:value",
    ],
  ])("%s", async (url, path) => {
    lines.length = 0;
    const app = express();
    app.use(assignRequestId);
    //* Refused before any route matched, as the global rate limiter does
    app.use((_req, _res, next) => next(new HttpError(429, "RATE_LIMITED", "")));
    app.use(errorMiddleware);

    await request(app).get(url);

    expect(lines).toEqual([expect.objectContaining({ path })]);
  });
});

describe("describeClient", () => {
  const ios =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const android = "Mozilla/5.0 (Linux; Android 16; Pixel 9";

  it.each([
    ["iOS / Safari", `${ios} Version/18.7 Mobile/15E148 Safari/604.1`],
    ["iOS / Chrome", `${ios} CriOS/143.0 Mobile/15E148 Safari/604.1`],
    ["iOS / LINE", `${ios} Mobile/15E148 Safari Line/15.1.0`],
    ["iOS / Facebook", `${ios} Mobile/22H20 [FBAN/FBIOS;FBAV/540.0]`],
    ["iOS / webview or home screen", `${ios} Mobile/15E148`],
    [
      "Android / webview",
      `${android}; wv) AppleWebKit/537.36 Version/4.0 Chrome/143.0 Mobile Safari/537.36`,
    ],
    [
      "Android / Chrome",
      `${android}) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36`,
    ],
    [
      "macOS / Safari",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15",
    ],
    ["other / other", undefined],
  ])("%s", (expected, userAgent) => {
    expect(describeClient(userAgent)).toBe(expected);
  });
});

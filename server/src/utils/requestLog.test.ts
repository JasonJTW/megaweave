import express from "express";
import { z } from "zod";
import { request } from "../testUtils/testApi";
import { errorMiddleware } from "./errorHandler";
import { HttpError } from "./httpError";
import { assignRequestId, describeClient } from "./requestLog";

const lines: Record<string, unknown>[] = [];
jest.mock("pino", () => {
  const write = (level: string) => (line: object) =>
    lines.push({ level, ...line });
  const pino = () => ({
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
  });
  return Object.assign(pino, { stdTimeFunctions: {} });
});

function appThatFailsWith(error: unknown) {
  const app = express();
  app.use(assignRequestId);
  app.get("/boom", (_req, _res, next) => next(error));
  app.use(errorMiddleware);
  return app;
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

  it("does not log that a visitor is signed out", async () => {
    await request(
      appThatFailsWith(new HttpError(401, "UNAUTHENTICATED", "Sign in")),
    ).get("/boom");

    expect(lines).toEqual([]);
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

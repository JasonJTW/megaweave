// How provider answers map to HTTP responses; signinRoute.db.test.ts covers the accounts.
import path from "path";
import SwaggerParser from "@apidevtools/swagger-parser";
import Ajv from "ajv";
import express, { NextFunction, Request, Response } from "express";
import { request } from "./testUtils/testApi";
import { signInWithProvider } from "./services/accountService";
import { sendSession } from "./session";
import type { UserSession } from "./schema";
import { authRateLimiter } from "./middleware/rateLimiter";
import { errorMiddleware } from "./utils/errorHandler";
import { assignRequestId, logRequest } from "./utils/requestLog";
import {
  verifyFacebookLimitedToken,
  verifyFacebookToken,
} from "./services/facebookAuth";

jest.mock("./services/facebookAuth", () => ({
  verifyFacebookToken: jest.fn(),
  verifyFacebookLimitedToken: jest.fn(),
}));

jest.mock("./services/accountService", () => ({
  signInWithProvider: jest.fn(),
}));

jest.mock("./session", () => ({
  sendSession: jest.fn(() => null),
}));

//* Google 驗證會連網抓憑證；這裡讓每個 credential 都驗證失敗
jest.mock("google-auth-library", () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: jest
      .fn()
      .mockRejectedValue(
        new Error("Wrong number of segments in token: not-a-jwt"),
      ),
  })),
}));

jest.mock("./utils/requestLog", () => ({
  ...jest.requireActual("./utils/requestLog"),
  logRequest: jest.fn(),
}));

jest.mock("./middleware/rateLimiter", () => ({
  authRateLimiter: [
    jest.fn((_req: Request, _res: Response, next: NextFunction) => next()),
  ],
  createRateLimiter:
    () => (_req: Request, _res: Response, next: NextFunction) =>
      next(),
}));

const EMAIL = "user@example.com";
const session: UserSession = {
  userId: 1,
  role: "user",
  username: "Facebook User",
  email: EMAIL,
  provider: "facebook",
  public_id: "pub-1",
  joined_at: new Date("2026-01-01T00:00:00Z"),
};

const opened = { sessionId: "session-1", user: session };

describe("POST /signin/google", () => {
  let app: express.Express;

  beforeAll(async () => {
    process.env.GOOGLE_CLIENT_ID =
      process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
    const { default: signinRouter } = await import("./signin");
    app = express();
    app.use(express.json());
    app.use("/signin", signinRouter);
    app.use(errorMiddleware);
  });

  it("returns 401 INVALID_SOCIAL_TOKEN for a credential Google rejects", async () => {
    const res = await request(app)
      .post("/signin/google")
      .send({ credential: "not-a-jwt" });

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("INVALID_SOCIAL_TOKEN");
    expect(sendSession).not.toHaveBeenCalled();
    //* The library quotes the credential; only why it refused it is logged
    expect(logRequest).toHaveBeenCalledWith(
      "warn",
      "request.rejected",
      expect.anything(),
      expect.anything(),
      {
        status: 401,
        errorCode: "INVALID_SOCIAL_TOKEN",
        reason: "Wrong number of segments",
      },
    );
  });
});

describe("POST /signin/problem", () => {
  let app: express.Express;

  beforeAll(async () => {
    process.env.GOOGLE_CLIENT_ID =
      process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
    const { default: signinRouter } = await import("./signin");
    app = express();
    app.use(assignRequestId, express.json());
    app.use("/signin", signinRouter);
    app.use(errorMiddleware);
  });

  beforeEach(() => jest.mocked(logRequest).mockClear());

  it("logs the problem and answers with its reference", async () => {
    const res = await request(app)
      .post("/signin/problem")
      .send({ problem: "google_button_missing", extra: "dropped" });

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ requestId: expect.stringMatching(/^\w{6}$/) });
    expect(logRequest).toHaveBeenCalledWith(
      "warn",
      "signin.problem",
      expect.anything(),
      expect.anything(),
      { problem: "google_button_missing" },
    );
  });

  it("does not use up sign-in attempts", async () => {
    const [signInLimiter] = authRateLimiter as unknown as jest.Mock[];
    signInLimiter.mockClear();

    await request(app)
      .post("/signin/problem")
      .send({ problem: "google_error" });
    expect(signInLimiter).not.toHaveBeenCalled();

    await request(app).post("/signin/google").send({ credential: "x" });
    expect(signInLimiter).toHaveBeenCalledTimes(1);
  });

  it("refuses text of the sender's own", async () => {
    const res = await request(app)
      .post("/signin/problem")
      .send({ problem: "free text for the log" });

    expect(res.status).toBe(400);
    //* The refusal itself is logged, without what was sent
    const [, , , , fields] = jest.mocked(logRequest).mock.calls[0];
    expect(jest.mocked(logRequest)).toHaveBeenCalledTimes(1);
    expect(fields).toEqual({
      status: 400,
      errorCode: "INVALID_REQUEST",
      reason: "Unknown problem",
    });
  });
});

describe("POST /signin/facebook", () => {
  let app: express.Express;

  beforeAll(async () => {
    process.env.GOOGLE_CLIENT_ID =
      process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
    const { default: signinRouter } = await import("./signin");
    app = express();
    app.use(express.json());
    app.use("/signin", signinRouter);
    app.use(errorMiddleware);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .spyOn(global, "fetch")
      .mockRejectedValue(new Error("Unexpected direct Graph call"));
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([
    { accessToken: "user-token" },
    { accessToken: "user-token", extra: "ignored" },
  ])(
    "creates a verified Facebook session for contract-valid body %j",
    async (body) => {
      jest.mocked(verifyFacebookToken).mockResolvedValue({
        ok: true,
        user: { id: "facebook-id", name: "Facebook User", email: EMAIL },
      });
      jest
        .mocked(signInWithProvider)
        .mockResolvedValue({ session: opened, tookOver: false });

      const res = await request(app).post("/signin/facebook").send(body);

      expect(res.status).toBe(200);
      expect(verifyFacebookToken).toHaveBeenCalledWith("user-token");
      expect(sendSession).toHaveBeenCalledWith(
        opened,
        expect.anything(),
        expect.anything(),
      );
    },
  );

  it("verifies a Limited Login authenticationToken with the OIDC verifier", async () => {
    jest.mocked(verifyFacebookLimitedToken).mockResolvedValue({
      ok: true,
      user: { id: "facebook-id", name: "Facebook User", email: EMAIL },
    });
    jest
      .mocked(signInWithProvider)
      .mockResolvedValue({ session: opened, tookOver: false });

    const res = await request(app)
      .post("/signin/facebook")
      .send({ authenticationToken: "limited-token" });

    expect(res.status).toBe(200);
    expect(verifyFacebookLimitedToken).toHaveBeenCalledWith("limited-token");
    expect(verifyFacebookToken).not.toHaveBeenCalled();
    expect(sendSession).toHaveBeenCalledWith(
      opened,
      expect.anything(),
      expect.anything(),
    );
  });

  let facebookBodySchema: object;
  beforeAll(async () => {
    const spec = await SwaggerParser.dereference(
      path.join(__dirname, "..", "openapi.yaml"),
    );
    const operation = spec.paths?.["/api/signin/facebook"]?.post as unknown as {
      requestBody: { content: { "application/json": { schema: object } } };
    };
    facebookBodySchema =
      operation.requestBody.content["application/json"].schema;
  });

  //* openapi.yaml and the Zod schema must accept the same bodies: a contract-valid body
  // reaches a verifier (401 here), any other body is a 400.
  it.each([
    [{ accessToken: "x" }, true],
    [{ authenticationToken: "x" }, true],
    [{ accessToken: "x", extra: "ignored" }, true],
    [{}, false],
    [{ accessToken: "" }, false],
    [{ authenticationToken: 123 }, false],
    [{ accessToken: "x", authenticationToken: "y" }, false],
    [{ accessToken: "x", authenticationToken: 123 }, false],
    [{ accessToken: 123, authenticationToken: "y" }, false],
  ])("agrees with openapi.yaml on body %j", async (body, contractValid) => {
    expect(new Ajv({ strict: false }).validate(facebookBodySchema, body)).toBe(
      contractValid,
    );

    const rejected = { ok: false, reason: "invalid" } as const;
    jest.mocked(verifyFacebookToken).mockResolvedValue(rejected);
    jest.mocked(verifyFacebookLimitedToken).mockResolvedValue(rejected);
    const res = await request(app).post("/signin/facebook").send(body);
    expect(res.status).toBe(contractValid ? 401 : 400);
  });

  it("maps a rejected Limited Login token to 401", async () => {
    jest
      .mocked(verifyFacebookLimitedToken)
      .mockResolvedValue({ ok: false, reason: "invalid" });

    const res = await request(app)
      .post("/signin/facebook")
      .send({ authenticationToken: "limited-token" });

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("INVALID_SOCIAL_TOKEN");
    expect(sendSession).not.toHaveBeenCalled();
  });

  it.each([
    [{ ok: false, reason: "invalid" }, 401, "INVALID_SOCIAL_TOKEN"],
    [{ ok: false, reason: "unavailable" }, 503, "SERVICE_UNAVAILABLE"],
    [
      { ok: true, user: { id: "facebook-id", name: "Facebook User" } },
      401,
      "INVALID_SOCIAL_TOKEN",
    ],
  ] as const)(
    "maps verifier result %j to HTTP %i %s",
    async (result, status, code) => {
      jest.mocked(verifyFacebookToken).mockResolvedValue(result);

      const res = await request(app)
        .post("/signin/facebook")
        .send({ accessToken: "user-token" });

      expect(res.status).toBe(status);
      expect(res.body.code).toBe(code);
      expect(sendSession).not.toHaveBeenCalled();
      expect(signInWithProvider).not.toHaveBeenCalled();
    },
  );

  it.each([
    {},
    { accessToken: "" },
    { accessToken: 123 },
    { accessToken: ["user-token"] },
    { authenticationToken: "" },
    { authenticationToken: 123 },
    { accessToken: "user-token", authenticationToken: "limited-token" },
  ])("rejects a missing or malformed access token (%j)", async (body) => {
    const res = await request(app).post("/signin/facebook").send(body);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
    expect(verifyFacebookToken).not.toHaveBeenCalled();
    expect(verifyFacebookLimitedToken).not.toHaveBeenCalled();
    expect(sendSession).not.toHaveBeenCalled();
  });
});

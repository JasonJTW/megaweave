// The routes that start a session hand the bearer token from sendSession to the
// client: in the body for `X-Session-Transport: bearer`, never for a cookie (web) request.
// Real MySQL for the account lookups; the session store and the identity providers are
// mocked at their module interfaces (ADR 0011).
import express, { NextFunction, Request, Response } from "express";
import { request } from "./testUtils/testApi";
import dbPool from "./utils/db";
import { sendSession } from "./session";
import { generateSalt, hashPassword } from "./passwordHasher";
import { verifyFacebookToken } from "./services/facebookAuth";
import { errorMiddleware } from "./utils/errorHandler";
import { closeDatabase, resetDb } from "./testUtils/db/reset";

jest.mock("./session", () => ({
  createUserSession: jest.fn().mockResolvedValue("session-1"),
  sendSession: jest.fn(),
}));
jest.mock("./services/facebookAuth", () => ({
  verifyFacebookToken: jest.fn(),
}));
jest.mock("./queue/queues", () => ({
  enqueueSendEmail: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("./middleware/rateLimiter", () => ({
  authRateLimiter: [
    (_req: Request, _res: Response, next: NextFunction) => next(),
  ],
  createRateLimiter:
    () => (_req: Request, _res: Response, next: NextFunction) =>
      next(),
}));
const mockVerifyIdToken = jest.fn();
jest.mock("google-auth-library", () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: (...args: unknown[]) => mockVerifyIdToken(...args),
  })),
}));

const PASSWORD = "password-123";
let app: express.Express;

beforeAll(async () => {
  // signin.ts fails fast at import time without this
  process.env.GOOGLE_CLIENT_ID =
    process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
  const { default: signinRouter } = await import("./signin");
  const { default: signupRouter } = await import("./signup");
  app = express();
  app.use(express.json());
  app.use("/api/signin", signinRouter);
  app.use("/api/signup", signupRouter);
  app.use(errorMiddleware);
});

beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterAll(closeDatabase);

//* Stands in for session.ts: a bearer request gets a token, a cookie request gets null
function sessionIssuesTokenFor(token: string) {
  jest
    .mocked(sendSession)
    .mockImplementation((_session, req) =>
      req.get("X-Session-Transport") === "bearer" ? token : null,
    );
}

async function createNativeUser(email: string) {
  const salt = generateSalt();
  await dbPool.execute(
    "INSERT INTO users (username, email, password, salt, providers, public_id) VALUES (?, ?, ?, ?, ?, UUID())",
    [
      "native-user",
      email,
      await hashPassword(PASSWORD, salt),
      salt,
      '["native"]',
    ],
  );
}

const transports = [
  {
    name: "a native app",
    headers: { "X-Session-Transport": "bearer" },
    token: true,
  },
  { name: "the web client", headers: {}, token: false },
];

describe.each(transports)("for $name", ({ headers, token }) => {
  function expectToken(body: Record<string, unknown>) {
    if (token) expect(body.token).toBe("issued-token");
    else expect(body).not.toHaveProperty("token");
  }

  beforeEach(() => sessionIssuesTokenFor("issued-token"));

  it("POST /api/signup", async () => {
    const res = await request(app).post("/api/signup").set(headers).send({
      username: "newcomer",
      email: "new@test.local",
      password: PASSWORD,
    });

    expect(res.status).toBe(200);
    expectToken(res.body);
    expect(res.body.user).not.toHaveProperty("password");
  });

  it("POST /api/signin", async () => {
    await createNativeUser("native@test.local");

    const res = await request(app)
      .post("/api/signin")
      .set(headers)
      .send({ email: "native@test.local", password: PASSWORD });

    expect(res.status).toBe(200);
    expectToken(res.body);
  });

  it("POST /api/signin/google", async () => {
    mockVerifyIdToken.mockResolvedValue({
      getPayload: () => ({
        sub: "google-1",
        email: "g@test.local",
        name: "G User",
        email_verified: true,
      }),
    });

    const res = await request(app)
      .post("/api/signin/google")
      .set(headers)
      .send({ credential: "google-id-token" });

    expect(res.status).toBe(200);
    expectToken(res.body);
  });

  it("POST /api/signin/facebook", async () => {
    jest.mocked(verifyFacebookToken).mockResolvedValue({
      ok: true,
      user: { id: "fb-1", name: "F User", email: "f@test.local" },
    });

    const res = await request(app)
      .post("/api/signin/facebook")
      .set(headers)
      .send({ accessToken: "fb-access-token" });

    expect(res.status).toBe(200);
    expectToken(res.body);
  });
});

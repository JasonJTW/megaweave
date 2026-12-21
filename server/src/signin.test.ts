// signin.test.ts
import path from "path";
import SwaggerParser from "@apidevtools/swagger-parser";
import Ajv from "ajv";
import express, { NextFunction, Request, Response } from "express";
import { request } from "./testUtils/testApi";
import dbPool from "./utils/db";
import { createUserSession } from "./session";
import { generateSalt, hashPassword } from "./passwordHasher";
import { errorMiddleware } from "./utils/errorHandler";
import {
  verifyFacebookLimitedToken,
  verifyFacebookToken,
} from "./services/facebookAuth";

jest.mock("./services/facebookAuth", () => ({
  verifyFacebookToken: jest.fn(),
  verifyFacebookLimitedToken: jest.fn(),
}));

jest.mock("./utils/db", () => ({
  __esModule: true,
  default: { execute: jest.fn() },
}));

jest.mock("./session", () => ({
  createUserSession: jest.fn().mockResolvedValue(undefined),
}));

//* Google 驗證會連網抓憑證；這裡讓每個 credential 都驗證失敗
jest.mock("google-auth-library", () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: jest
      .fn()
      .mockRejectedValue(new Error("Wrong number of segments in token")),
  })),
}));

jest.mock("./middleware/rateLimiter", () => ({
  authRateLimiter: [
    (_req: Request, _res: Response, next: NextFunction) => next(),
  ],
}));

const EMAIL = "user@example.com";
const PASSWORD = "password-123";

type UserRow = {
  id: number;
  email: string;
  username: string;
  custom_name: string | null;
  role: string;
  providers: string;
  password: string | null;
  salt: string | null;
  avatar_url: string | null;
  avatar_key: string | null;
  public_id: string;
  created_at: Date;
};

function mockUserRow(overrides: Partial<UserRow>) {
  const row: UserRow = {
    id: 1,
    email: EMAIL,
    username: "tester",
    custom_name: null,
    role: "user",
    providers: JSON.stringify(["native"]),
    password: null,
    salt: null,
    avatar_url: null,
    avatar_key: null,
    public_id: "pub-1",
    created_at: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
  (dbPool.execute as jest.Mock).mockResolvedValueOnce([[row], []]);
}

describe("POST /signin (native)", () => {
  let app: express.Express;
  let salt: string;
  let hashed: string;

  beforeAll(async () => {
    // signin.ts fails fast at import time without this
    process.env.GOOGLE_CLIENT_ID =
      process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
    const { default: signinRouter } = await import("./signin");
    app = express();
    app.use(express.json());
    app.use("/signin", signinRouter);
    app.use(errorMiddleware);

    salt = generateSalt();
    hashed = await hashPassword(PASSWORD, salt);
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const signin = () =>
    request(app).post("/signin").send({ email: EMAIL, password: PASSWORD });

  it("signs in with the correct password", async () => {
    mockUserRow({ password: hashed, salt });

    const res = await signin();

    expect(res.status).toBe(200);
    expect(createUserSession).toHaveBeenCalledTimes(1);
  });

  it("returns 401 when the stored hash is corrupted", async () => {
    mockUserRow({ password: "not-a-hex-hash", salt });

    const res = await signin();

    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      code: "INVALID_CREDENTIALS",
      errorMessage: "Invalid email or password",
    });
    expect(createUserSession).not.toHaveBeenCalled();
  });

  it.each([
    ["password", { password: null, salt: "0".repeat(32) }],
    ["salt", { password: "ab".repeat(64), salt: null }],
  ])(
    "returns 401 when a native user is missing %s",
    async (_label, credentials) => {
      mockUserRow(credentials);

      const res = await signin();

      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        code: "INVALID_CREDENTIALS",
        errorMessage: "Invalid email or password",
      });
      expect(createUserSession).not.toHaveBeenCalled();
    },
  );

  it("points social-only users to their provider", async () => {
    mockUserRow({ providers: JSON.stringify(["google"]) });

    const res = await signin();

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("USE_SOCIAL_SIGNIN");
    expect(res.body.params).toEqual({ providers: "Google" });
    expect(createUserSession).not.toHaveBeenCalled();
  });
});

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
    expect(createUserSession).not.toHaveBeenCalled();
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
      mockUserRow({ providers: JSON.stringify(["facebook"]) });
      (dbPool.execute as jest.Mock)
        .mockResolvedValueOnce([[{ id: 1 }], []])
        .mockResolvedValueOnce([{}, []]);
      mockUserRow({ providers: JSON.stringify(["facebook"]) });

      const res = await request(app).post("/signin/facebook").send(body);

      expect(res.status).toBe(200);
      expect(verifyFacebookToken).toHaveBeenCalledWith("user-token");
      expect(createUserSession).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 1,
          email: EMAIL,
          provider: "facebook",
        }),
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
    mockUserRow({ providers: JSON.stringify(["facebook"]) });
    (dbPool.execute as jest.Mock)
      .mockResolvedValueOnce([[{ id: 1 }], []])
      .mockResolvedValueOnce([{}, []]);
    mockUserRow({ providers: JSON.stringify(["facebook"]) });

    const res = await request(app)
      .post("/signin/facebook")
      .send({ authenticationToken: "limited-token" });

    expect(res.status).toBe(200);
    expect(verifyFacebookLimitedToken).toHaveBeenCalledWith("limited-token");
    expect(verifyFacebookToken).not.toHaveBeenCalled();
    expect(createUserSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 1, provider: "facebook" }),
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
    expect(createUserSession).not.toHaveBeenCalled();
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
      expect(createUserSession).not.toHaveBeenCalled();
      expect(dbPool.execute).not.toHaveBeenCalled();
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
    expect(createUserSession).not.toHaveBeenCalled();
  });
});

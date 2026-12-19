// signin.test.ts
import express, { NextFunction, Request, Response } from "express";
import { request } from "./testUtils/testApi";
import dbPool from "./utils/db";
import { createUserSession } from "./session";
import { generateSalt, hashPassword } from "./passwordHasher";
import { errorMiddleware } from "./utils/errorHandler";
import { verifyFacebookToken } from "./services/facebookAuth";

jest.mock("./services/facebookAuth", () => ({
  verifyFacebookToken: jest.fn(),
}));

jest.mock("./utils/db", () => ({
  __esModule: true,
  default: { execute: jest.fn() },
}));

jest.mock("./session", () => ({
  createUserSession: jest.fn().mockResolvedValue(undefined),
}));

//* Google 驗證會連網抓憑證；預設讓每個 credential 都驗證失敗，個別測試再換成成功
const mockVerifyIdToken = jest.fn();
jest.mock("google-auth-library", () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: (...args: unknown[]) => mockVerifyIdToken(...args),
  })),
}));

beforeEach(() => {
  mockVerifyIdToken.mockRejectedValue(
    new Error("Wrong number of segments in token"),
  );
});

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

  it("puts the session token in the body when the session module issues one", async () => {
    mockUserRow({ password: hashed, salt });
    jest.mocked(createUserSession).mockResolvedValueOnce("a1b2c3");

    const res = await signin().set("X-Session-Transport", "bearer");

    expect(res.status).toBe(200);
    expect(res.body.token).toBe("a1b2c3");
  });

  it("leaves the token out of the body for a cookie sign-in", async () => {
    mockUserRow({ password: hashed, salt });
    jest.mocked(createUserSession).mockResolvedValueOnce(null);

    const res = await signin();

    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("token");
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

  describe("with a credential Google accepts", () => {
    beforeEach(() => {
      jest.clearAllMocks();
      mockVerifyIdToken.mockResolvedValue({
        getPayload: () => ({ sub: "google-id", email: EMAIL, name: "G User" }),
      });
      mockUserRow({ providers: JSON.stringify(["google"]) });
      (dbPool.execute as jest.Mock)
        .mockResolvedValueOnce([[{ id: 1 }], []])
        .mockResolvedValueOnce([{}, []]);
      mockUserRow({ providers: JSON.stringify(["google"]) });
    });

    it("returns the session token for a native app sign-in", async () => {
      jest.mocked(createUserSession).mockResolvedValueOnce("9009");

      const res = await request(app)
        .post("/signin/google")
        .set("X-Session-Transport", "bearer")
        .send({ credential: "google-id-token" });

      expect(res.status).toBe(200);
      expect(res.body.token).toBe("9009");
      expect(createUserSession).toHaveBeenCalledWith(
        expect.objectContaining({ email: EMAIL, provider: "google" }),
        expect.anything(),
        expect.anything(),
      );
    });

    it("leaves the token out for a cookie sign-in", async () => {
      jest.mocked(createUserSession).mockResolvedValueOnce(null);

      const res = await request(app)
        .post("/signin/google")
        .send({ credential: "google-id-token" });

      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty("token");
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

  it("returns the session token for a native app sign-in", async () => {
    jest.mocked(verifyFacebookToken).mockResolvedValue({
      ok: true,
      user: { id: "facebook-id", name: "Facebook User", email: EMAIL },
    });
    mockUserRow({ providers: JSON.stringify(["facebook"]) });
    (dbPool.execute as jest.Mock)
      .mockResolvedValueOnce([[{ id: 1 }], []])
      .mockResolvedValueOnce([{}, []]);
    mockUserRow({ providers: JSON.stringify(["facebook"]) });
    jest.mocked(createUserSession).mockResolvedValueOnce("f00d");

    const res = await request(app)
      .post("/signin/facebook")
      .set("X-Session-Transport", "bearer")
      .send({ accessToken: "user-token" });

    expect(res.status).toBe(200);
    expect(res.body.token).toBe("f00d");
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
  ])("rejects a missing or malformed access token (%j)", async (body) => {
    const res = await request(app).post("/signin/facebook").send(body);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
    expect(verifyFacebookToken).not.toHaveBeenCalled();
    expect(createUserSession).not.toHaveBeenCalled();
  });
});

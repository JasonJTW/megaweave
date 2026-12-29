// POST /api/signin* against real MySQL (ADR 0011): which account a sign-in ends up in.
// The session store and the identity providers are mocked at their module interfaces;
// signin.test.ts covers how provider answers map to HTTP errors.
import express, { NextFunction, Request, Response } from "express";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import { request } from "./testUtils/testApi";
import dbPool from "./utils/db";
import { createUserSession, revokeSessionsForUser } from "./session";
import { generateSalt, hashPassword } from "./passwordHasher";
import {
  verifyFacebookLimitedToken,
  verifyFacebookToken,
} from "./services/facebookAuth";
import { errorMiddleware } from "./utils/errorHandler";
import { closeDatabase, resetDb } from "./testUtils/db/reset";

jest.mock("./session", () => ({
  createUserSession: jest.fn(),
  sendSession: jest.fn(() => null),
  revokeSessionsForUser: jest.fn(),
}));
jest.mock("./services/facebookAuth", () => ({
  verifyFacebookToken: jest.fn(),
  verifyFacebookLimitedToken: jest.fn(),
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

const EMAIL = "user@test.local";
const PASSWORD = "password-123";
let app: express.Express;

beforeAll(async () => {
  // signin.ts fails fast at import time without this
  process.env.GOOGLE_CLIENT_ID =
    process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
  const { default: signinRouter } = await import("./signin");
  app = express();
  app.use(express.json());
  app.use("/api/signin", signinRouter);
  app.use(errorMiddleware);
});

beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  jest.mocked(createUserSession).mockResolvedValue("session-1");
  jest.mocked(revokeSessionsForUser).mockResolvedValue();
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterAll(closeDatabase);

type Person = { id: string; email: string; name?: string };

const social = {
  Google: {
    idColumn: "google_id",
    signIn({ id, email, name = "Some One" }: Person) {
      mockVerifyIdToken.mockResolvedValue({
        getPayload: () => ({ sub: id, email, name, email_verified: true }),
      });
      return request(app)
        .post("/api/signin/google")
        .send({ credential: "google-id-token" });
    },
  },
  Facebook: {
    idColumn: "facebook_id",
    signIn({ id, email, name = "Some One" }: Person) {
      jest
        .mocked(verifyFacebookToken)
        .mockResolvedValue({ ok: true, user: { id, email, name } });
      return request(app)
        .post("/api/signin/facebook")
        .send({ accessToken: "fb-token" });
    },
  },
  "Facebook Limited Login": {
    idColumn: "facebook_id",
    signIn({ id, email, name = "Some One" }: Person) {
      jest
        .mocked(verifyFacebookLimitedToken)
        .mockResolvedValue({ ok: true, user: { id, email, name } });
      return request(app)
        .post("/api/signin/facebook")
        .send({ authenticationToken: "limited-token" });
    },
  },
};

async function createUser(
  fields: {
    email?: string;
    username?: string;
    password?: string | null;
    salt?: string | null;
    providers?: string[];
    google_id?: string;
    profileName?: string | null;
  } = {},
): Promise<number> {
  const salt = generateSalt();
  const [result] = await dbPool.execute<ResultSetHeader>(
    `INSERT INTO users (username, email, password, salt, providers, google_id, public_id)
     VALUES (?, ?, ?, ?, ?, ?, UUID())`,
    [
      fields.username ?? "tester",
      fields.email ?? EMAIL,
      fields.password === undefined
        ? await hashPassword(PASSWORD, salt)
        : fields.password,
      fields.salt === undefined ? salt : fields.salt,
      JSON.stringify(fields.providers ?? ["native"]),
      fields.google_id ?? null,
    ],
  );
  if (fields.profileName !== null) {
    await dbPool.execute(
      "INSERT INTO user_profiles (user_id, custom_name) VALUES (?, ?)",
      [result.insertId, fields.profileName ?? "tester"],
    );
  }
  return result.insertId;
}

async function accounts() {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    `SELECT u.id, u.email, u.password, u.google_id, u.facebook_id, u.providers,
            (SELECT COUNT(*) FROM push_devices d WHERE d.user_id = u.id) AS devices,
            up.custom_name, up.contact_email
     FROM users u LEFT JOIN user_profiles up ON up.user_id = u.id ORDER BY u.id`,
  );
  return rows;
}

const sessionUser = () => jest.mocked(createUserSession).mock.lastCall?.[0];

describe("with email and password", () => {
  const signIn = (password = PASSWORD) =>
    request(app).post("/api/signin").send({ email: EMAIL, password });

  it("opens a session under the display name", async () => {
    const userId = await createUser({ profileName: "Nickname" });

    expect((await signIn()).status).toBe(200);
    expect(sessionUser()).toMatchObject({
      userId,
      email: EMAIL,
      username: "Nickname",
      provider: "native",
    });
  });

  it("signs in an account that has no profile row", async () => {
    await createUser({ username: "orphan", profileName: null });

    expect((await signIn()).status).toBe(200);
    expect(sessionUser()).toMatchObject({ username: "orphan" });
  });

  it.each([
    ["a wrong password", {}, "wrong-password"],
    ["a corrupted hash", { password: "not-a-hex-hash" }, PASSWORD],
    ["a native account without a hash", { password: null }, PASSWORD],
    ["a native account without a salt", { salt: null }, PASSWORD],
    ["an unknown email", { email: "other@test.local" }, PASSWORD],
  ])("returns 401 for %s", async (_label, fields, password) => {
    await createUser(fields);

    const res = await signIn(password);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      code: "INVALID_CREDENTIALS",
      errorMessage: "Invalid email or password",
    });
    expect(createUserSession).not.toHaveBeenCalled();
  });

  it("points a social-only account to its provider", async () => {
    await createUser({ password: null, salt: null, providers: ["google"] });

    const res = await signIn();

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("USE_SOCIAL_SIGNIN");
    expect(res.body.params).toEqual({ providers: "Google" });
    expect(createUserSession).not.toHaveBeenCalled();
  });
});

describe.each(Object.entries(social))("with %s", (_name, provider) => {
  const { idColumn, signIn } = provider;

  it("creates one account, without publishing its email", async () => {
    const person = { id: "p-1", email: EMAIL, name: "Some One" };

    expect((await signIn(person)).status).toBe(200);
    expect((await signIn(person)).status).toBe(200);

    expect(await accounts()).toEqual([
      expect.objectContaining({
        email: EMAIL,
        [idColumn]: "p-1",
        custom_name: "Some One",
        contact_email: null,
      }),
    ]);
  });

  it("creates one account when two first sign-ins arrive together", async () => {
    const person = { id: "p-1", email: EMAIL };

    const both = await Promise.all([signIn(person), signIn(person)]);

    expect(both.map((res) => res.status)).toEqual([200, 200]);
    expect(await accounts()).toHaveLength(1);
  });

  it("cuts a long display name to 30 characters", async () => {
    const name = "織".repeat(29) + "🧶🧶🧶";

    expect((await signIn({ id: "p-1", email: EMAIL, name })).status).toBe(200);

    const [account] = await accounts();
    expect(account.custom_name).toBe("織".repeat(29) + "🧶");
  });

  it("links itself to the account with the same email", async () => {
    const userId = await createUser();

    expect((await signIn({ id: "p-1", email: EMAIL })).status).toBe(200);

    expect(sessionUser()).toMatchObject({ userId, username: "tester" });
    const [account, ...others] = await accounts();
    expect(others).toEqual([]);
    expect(account[idColumn]).toBe("p-1");
  });

  //* Sign-up proves nothing about who owns the email, so whoever made the account loses it
  it("takes over an account whose email nobody had proven", async () => {
    const userId = await createUser();
    await dbPool.execute(
      `INSERT INTO push_devices (user_id, endpoint, p256dh, auth)
       VALUES (?, 'https://push.test/1', 'key', 'secret')`,
      [userId],
    );
    const order: string[] = [];
    jest.mocked(revokeSessionsForUser).mockImplementation(async (id) => {
      expect(id).toBe(userId);
      order.push("revoke");
    });
    jest.mocked(createUserSession).mockImplementation(async () => {
      order.push("create");
      return "session-1";
    });

    const res = await signIn({ id: "p-1", email: EMAIL });

    expect(res.status).toBe(200);
    expect(res.body.passwordRemoved).toBe(true);
    expect(order).toEqual(["revoke", "create"]);
    const [account] = await accounts();
    expect(account.password).toBeNull();
    expect(account.providers).toHaveLength(1);
    expect(Number(account.devices)).toBe(0);
    const old = await request(app)
      .post("/api/signin")
      .send({ email: EMAIL, password: PASSWORD });
    expect(old.status).toBe(400);
    expect(old.body.code).toBe("USE_SOCIAL_SIGNIN");
  });

  it("links nothing when the old sessions cannot be ended", async () => {
    await createUser();
    const before = await accounts();
    jest
      .mocked(revokeSessionsForUser)
      .mockRejectedValueOnce(new Error("Redis is down"));

    expect((await signIn({ id: "p-1", email: EMAIL })).status).toBe(500);

    expect(await accounts()).toEqual(before);
    expect(createUserSession).not.toHaveBeenCalled();
  });

  it("takes nothing over from an account it is already linked to", async () => {
    await signIn({ id: "p-1", email: EMAIL });
    const salt = generateSalt();
    await dbPool.execute("UPDATE users SET password = ?, salt = ?", [
      await hashPassword(PASSWORD, salt),
      salt,
    ]);

    const res = await signIn({ id: "p-1", email: EMAIL });

    expect(res.body).not.toHaveProperty("passwordRemoved");
    expect((await accounts())[0].password).not.toBeNull();
    expect(revokeSessionsForUser).not.toHaveBeenCalled();
  });

  it("adds a missing profile, with the name cut and no contact email", async () => {
    await createUser({ username: "u".repeat(40), profileName: null });

    expect((await signIn({ id: "p-1", email: EMAIL })).status).toBe(200);

    const [account] = await accounts();
    expect(account.custom_name).toBe("u".repeat(30));
    expect(account.contact_email).toBeNull();
  });

  it("finds the account by the provider's id after the email there changed", async () => {
    await signIn({ id: "p-1", email: "old@test.local" });
    const [{ id: userId }] = await accounts();

    const res = await signIn({ id: "p-1", email: "new@test.local" });

    expect(res.status).toBe(200);
    expect(sessionUser()).toMatchObject({ userId, email: "old@test.local" });
    expect(await accounts()).toHaveLength(1);
  });

  it("stays in its own account when the new email belongs to someone else", async () => {
    await signIn({ id: "p-1", email: "old@test.local" });
    const [{ id: userId }] = await accounts();
    await createUser({ email: "taken@test.local" });
    const before = await accounts();

    const res = await signIn({ id: "p-1", email: "taken@test.local" });

    expect(res.status).toBe(200);
    expect(sessionUser()).toMatchObject({ userId });
    expect(await accounts()).toEqual(before);
  });

  it("refuses an email whose account is linked to another id", async () => {
    await signIn({ id: "p-1", email: EMAIL });
    const before = await accounts();
    jest.mocked(createUserSession).mockClear();

    const res = await signIn({ id: "p-2", email: EMAIL });

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("INVALID_SOCIAL_TOKEN");
    expect(createUserSession).not.toHaveBeenCalled();
    expect(await accounts()).toEqual(before);
  });
});

it("a second provider takes nothing over", async () => {
  await social.Facebook.signIn({ id: "f-1", email: EMAIL });
  await dbPool.execute("UPDATE users SET password = 'hash', salt = 'salt'");

  const res = await social.Google.signIn({ id: "g-1", email: EMAIL });

  expect(res.status).toBe(200);
  expect(res.body).not.toHaveProperty("passwordRemoved");
  expect(revokeSessionsForUser).not.toHaveBeenCalled();
  expect(await accounts()).toEqual([
    expect.objectContaining({
      password: "hash",
      google_id: "g-1",
      facebook_id: "f-1",
      providers: ["facebook", "google"],
    }),
  ]);
});

it.each([false, undefined, "true"])(
  "refuses a Google token whose email_verified is %p",
  async (email_verified) => {
    await createUser();
    mockVerifyIdToken.mockResolvedValue({
      getPayload: () => ({ sub: "g-1", email: EMAIL, email_verified }),
    });

    const res = await request(app)
      .post("/api/signin/google")
      .send({ credential: "google-id-token" });

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("INVALID_SOCIAL_TOKEN");
    expect(createUserSession).not.toHaveBeenCalled();
    expect((await accounts())[0].google_id).toBeNull();
  },
);

// Resetting a forgotten password (#474, ADR 0018) through the routes, the real session store
// (in-memory Redis) and MySQL: who gets a link, what it does once, and who is still signed in.
import type { Express, NextFunction, Request, Response } from "express";
import type { RowDataPacket } from "mysql2";
import { request } from "./testUtils/testApi";
import dbPool from "./utils/db";
import { getCacheRedisClient } from "./utils/redis";
import { setSocketIO } from "./utils/socket";
import type { FakeSessionRedis } from "./testUtils/fakeSessionRedis";
import { enqueueSendEmail } from "./queue/queues";
import { createEmailToken } from "./services/emailOwnership";
import { closeDatabase, resetDb } from "./testUtils/db/reset";

jest.mock("./queue/queues", () => ({ enqueueSendEmail: jest.fn() }));
jest.mock("./utils/redis", () => {
  const { FakeSessionRedis } = jest.requireActual(
    "./testUtils/fakeSessionRedis",
  );
  const fake = new FakeSessionRedis();
  return {
    getCacheRedisClient: () => fake,
    connectRedis: async () => {},
    isRedisConnected: () => true,
  };
});
jest.mock("./middleware/rateLimiter", () => {
  const pass = (_req: Request, _res: Response, next: NextFunction) => next();
  // The route's own limit is real, and off unless ENABLE_RATE_LIMIT_TEST is set
  return {
    ...jest.requireActual("./middleware/rateLimiter"),
    authRateLimiter: pass,
  };
});
jest.mock("google-auth-library", () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: async () => ({
      getPayload: () => ({
        sub: "google-1",
        email: "ann@test.local",
        name: "Ann",
        email_verified: true,
      }),
    }),
  })),
}));

const EMAIL = "ann@test.local";
const OLD_PASSWORD = "old-password-1";
const NEW_PASSWORD = "new-password-1";
type Session = Record<string, string>;
const redis = getCacheRedisClient() as unknown as FakeSessionRedis;
let app: Express;

beforeAll(async () => {
  process.env.GOOGLE_CLIENT_ID =
    process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
  const { createApp } = await import("./app");
  app = createApp({ corsOrigins: [], enableHttps: false });
});
beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  jest.mocked(enqueueSendEmail).mockResolvedValue(undefined);
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.ENABLE_RATE_LIMIT_TEST;
  redis.down = false;
  setSocketIO(null as never);
  jest.restoreAllMocks();
});
afterAll(closeDatabase);

async function open(path: string, body: object): Promise<Session> {
  const res = await request(app)
    .post(path)
    .set("X-Session-Transport", "bearer")
    .send(body);
  expect(res.status).toBe(200);
  return { Authorization: `Bearer ${res.body.token}` };
}
const signUp = () =>
  open("/api/signup", {
    username: "ann",
    email: EMAIL,
    password: OLD_PASSWORD,
  });
const signInStatus = async (password: string) =>
  (await request(app).post("/api/signin").send({ email: EMAIL, password }))
    .status;
const google = () =>
  request(app)
    .post("/api/signin/google")
    .set("X-Session-Transport", "bearer")
    .send({ credential: "google-id-token" });
const whoAmI = (session: Session) =>
  request(app).get("/api/currentUser").set(session);
const askFor = (email: unknown) =>
  request(app).post("/api/password-reset").send({ email });
const reset = (token: unknown, password: unknown = NEW_PASSWORD) =>
  request(app).put("/api/password-reset").send({ token, password });

async function account() {
  const [[row]] = await dbPool.execute<RowDataPacket[]>(
    "SELECT * FROM users WHERE email = ?",
    [EMAIL],
  );
  return row;
}
const linkFor = async (
  purpose: "reset-password" | "verify-email" = "reset-password",
) => createEmailToken((await account()).id, purpose);

/** Until this many requests wait for an account's lock; fails when they don't. */
async function waitingForAccount(count: number) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const [waiting] = await dbPool.query<RowDataPacket[]>(
      `SELECT id FROM information_schema.processlist
       WHERE info LIKE '%FOR UPDATE%' AND id <> CONNECTION_ID()`,
    );
    if (waiting.length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("The requests did not wait for the account's lock");
}

it("sends a link to an account, and answers the same without one", async () => {
  await signUp();
  jest.mocked(enqueueSendEmail).mockClear();

  const known = await askFor("Ann@Test.local");
  const unknown = await askFor("nobody@test.local");

  expect(known.status).toBe(202);
  expect([unknown.status, unknown.body]).toEqual([known.status, known.body]);
  expect(jest.mocked(enqueueSendEmail).mock.calls).toEqual([
    [{ template: "reset-password", recipientId: (await account()).id }],
  ]);
  const invalid = await askFor("not an email");
  expect([invalid.status, invalid.body.code]).toEqual([
    400,
    "VALIDATION_FAILED",
  ]);
});

it("sends an address three links in 10 minutes, account or not", async () => {
  process.env.ENABLE_RATE_LIMIT_TEST = "true";
  await signUp();
  for (const address of [EMAIL, "limited@test.local"]) {
    const statuses = [];
    for (const email of [
      address,
      address.toUpperCase(),
      address,
      address.toUpperCase(),
    ]) {
      statuses.push((await askFor(email)).status);
    }
    expect(statuses).toEqual([202, 202, 202, 429]);
  }
});

it("replaces the password, verifies the email and signs everyone out", async () => {
  const phone = await signUp();
  const { id } = await account();
  await dbPool.execute(
    `INSERT INTO push_devices (user_id, endpoint, p256dh, auth)
     VALUES (?, 'https://push.test/1', 'key', 'auth')`,
    [id],
  );
  const disconnectSockets = jest.fn();
  setSocketIO({ in: () => ({ disconnectSockets }) } as never);

  const res = await reset(await linkFor());

  expect(res.status).toBe(200);
  expect(res.headers).not.toHaveProperty("set-cookie");
  expect((await whoAmI(phone)).status).toBe(401);
  expect(disconnectSockets).toHaveBeenCalledWith(true);
  const [devices] = await dbPool.execute("SELECT id FROM push_devices");
  expect(devices).toEqual([]);
  expect(await signInStatus(OLD_PASSWORD)).toBe(401);
  const session = await open("/api/signin", {
    email: EMAIL,
    password: NEW_PASSWORD,
  });
  expect((await whoAmI(session)).body.user.email_status).toBe("verified");
  //* Proven now, so a first Google sign-in links and keeps the password
  expect((await google()).body).not.toHaveProperty("passwordRemoved");
  expect(await signInStatus(NEW_PASSWORD)).toBe(200);
});

it("gives an account made with Google a password too", async () => {
  expect((await google()).status).toBe(200);

  expect((await reset(await linkFor())).status).toBe(200);

  expect(await signInStatus(NEW_PASSWORD)).toBe(200);
  expect((await account()).providers).toEqual(["google", "native"]);
});

describe("the link", () => {
  const refused = [400, "RESET_LINK_INVALID"];
  const outcome = async (token: unknown, password?: string) => {
    const { status, body } = await reset(token, password);
    return status === 200 ? 200 : [status, body.code];
  };

  it("works once, and the ones sent before it stop working too", async () => {
    await signUp();
    const [first, second] = [await linkFor(), await linkFor()];

    expect(await outcome(second)).toBe(200);
    expect(await outcome(second, "another-password")).toEqual(refused);
    expect(await outcome(first, "another-password")).toEqual(refused);
    expect(await signInStatus(NEW_PASSWORD)).toBe(200);
  });

  it("works once when it is used twice at the same moment", async () => {
    await signUp();
    const token = await linkFor();

    //* Both passed the first look at the token, and wait for the account
    const holder = await dbPool.getConnection();
    await holder.beginTransaction();
    await holder.query("SELECT id FROM users FOR UPDATE");
    const both = Promise.all([
      outcome(token, "password-a"),
      outcome(token, "password-b"),
    ]);
    try {
      await waitingForAccount(2);
    } finally {
      await holder.rollback();
      holder.release();
    }
    const outcomes = await both;

    expect(outcomes).toEqual(expect.arrayContaining([200, refused]));
  });

  it("is refused after an hour, when made up, or sent to verify the email", async () => {
    await signUp();
    const wrong = [await linkFor("verify-email"), "0".repeat(64), "short"];
    for (const token of [...wrong, undefined]) {
      expect(await outcome(token)).toEqual(refused);
    }
    const token = await linkFor();
    const [[{ expires_at }]] = await dbPool.execute<RowDataPacket[]>(
      "SELECT expires_at FROM email_tokens WHERE purpose = 'reset-password'",
    );
    expect(expires_at.getTime()).toBeLessThanOrEqual(Date.now() + 3_600_000);
    await dbPool.execute(
      "UPDATE email_tokens SET expires_at = NOW() - INTERVAL 1 SECOND",
    );
    expect(await outcome(token)).toEqual(refused);
    expect(await signInStatus(OLD_PASSWORD)).toBe(200);
  });

  it("does not verify the email like the other kind of link", async () => {
    const session = await signUp();
    const res = await request(app)
      .put("/api/me/email-verification")
      .set(session)
      .send({ token: await linkFor() });
    expect(res.body.code).toBe("EMAIL_LINK_INVALID");
  });

  it("still works after a password that is too short", async () => {
    await signUp();
    const token = await linkFor();

    expect(await outcome(token, "short")).toEqual([400, "VALIDATION_FAILED"]);
    expect(await outcome(token)).toBe(200);
  });

  //* Otherwise whoever knew the old password would stay signed in
  it("changes nothing and can be used again when nobody can be signed out", async () => {
    await signUp();
    const token = await linkFor();
    jest.spyOn(console, "error").mockImplementation(() => {});
    redis.down = true;

    expect((await reset(token)).status).toBe(500);

    redis.down = false;
    expect((await account()).email_verified_at).toBeNull();
    expect(await signInStatus(OLD_PASSWORD)).toBe(200);
    expect(await outcome(token)).toBe(200);
  });
});

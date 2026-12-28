// A provider sign-in that takes over an unproven account (#392), through the real session
// store (in-memory Redis) and MySQL: who is still signed in afterwards, and who may set the
// next password. signinRoute.db.test.ts covers which account a sign-in ends up in.
import cookieParser from "cookie-parser";
import express, { NextFunction, Request, Response } from "express";
import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import { request } from "./testUtils/testApi";
import { errorMiddleware } from "./utils/errorHandler";
import dbPool from "./utils/db";
import { getCacheRedisClient } from "./utils/redis";
import { setSocketIO } from "./utils/socket";
import type { FakeSessionRedis } from "./testUtils/fakeSessionRedis";
import { revokeSessionsForUser } from "./session";
import { verifyPassword } from "./passwordHasher";
import { closeDatabase, resetDb } from "./testUtils/db/reset";

jest.mock("./queue/queues", () => ({
  enqueueSendEmail: jest.fn().mockResolvedValue(undefined),
}));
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
  return { authRateLimiter: pass, createRateLimiter: () => pass };
});
const realHasher =
  jest.requireActual<typeof import("./passwordHasher")>("./passwordHasher");
jest.mock("./passwordHasher", () => ({
  ...jest.requireActual("./passwordHasher"),
  verifyPassword: jest.fn(),
}));
jest.mock("google-auth-library", () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: async () => ({
      getPayload: () => ({
        sub: "google-1",
        email: "owner@test.local",
        name: "Owner",
        email_verified: true,
      }),
    }),
  })),
}));

const EMAIL = "owner@test.local";
const OLD_PASSWORD = "old-password-1";
const NEW_PASSWORD = "new-password-1";
const START = Date.UTC(2026, 0, 1);
let now = START;
let app: express.Express;

beforeAll(async () => {
  process.env.GOOGLE_CLIENT_ID =
    process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
  // Push is off without keys; nothing is sent here
  process.env.VAPID_PUBLIC_KEY = "public";
  process.env.VAPID_PRIVATE_KEY = "private";
  process.env.VAPID_SUBJECT = "mailto:push@megaweave.test";
  app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/signup", (await import("./signup")).default);
  app.use("/api/signin", (await import("./signin")).default);
  app.use("/api/me", (await import("./me")).default);
  app.use("/api/push", (await import("./push")).default);
  app.use("/api/currentUser", (await import("./currentUser")).default);
  app.use(errorMiddleware);
});

beforeEach(async () => {
  await resetDb();
  now = START;
  jest.mocked(verifyPassword).mockImplementation(realHasher.verifyPassword);
  jest.spyOn(Date, "now").mockImplementation(() => now);
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  setSocketIO(null as never);
  jest.restoreAllMocks();
});
afterAll(closeDatabase);

/** Posts to a route that opens a session and returns the header that carries it. */
async function openSession(
  path: string,
  body: object,
  transport: "cookie" | "bearer" = "bearer",
): Promise<Record<string, string>> {
  const res = await request(app)
    .post(path)
    .set(transport === "bearer" ? { "X-Session-Transport": "bearer" } : {})
    .send(body);
  expect(res.status).toBe(200);
  if (transport === "bearer") {
    return { Authorization: `Bearer ${res.body.token}` };
  }
  const cookies = res.headers["set-cookie"] as unknown as string[];
  return { Cookie: cookies.map((c) => c.split(";")[0]).join("; ") };
}

const redis = getCacheRedisClient() as unknown as FakeSessionRedis;

const pushDevice = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  keys: {
    p256dh: Buffer.alloc(65, 4).toString("base64url"),
    auth: Buffer.alloc(16, 1).toString("base64url"),
  },
};

/** Until a request waits for an account's lock; fails when none does. */
async function lockIsAwaited() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const [waiting] = await dbPool.query<RowDataPacket[]>(
      `SELECT id FROM information_schema.processlist
       WHERE info LIKE '%FOR UPDATE%' AND id <> CONNECTION_ID()`,
    );
    if (waiting.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("No request waited for the account's lock");
}

const signUp = () =>
  openSession("/api/signup", {
    username: "squatter",
    email: EMAIL,
    password: OLD_PASSWORD,
  });
const signInWithPassword = (
  password: string,
  transport?: "cookie" | "bearer",
) => openSession("/api/signin", { email: EMAIL, password }, transport);
const signInWithGoogle = () =>
  openSession("/api/signin/google", { credential: "google-id-token" });
const whoAmI = async (session: Record<string, string>) =>
  (await request(app).get("/api/currentUser").set(session)).status;
const setPassword = async (
  session: Record<string, string>,
  password: string,
) => {
  const { body } = await request(app).get("/api/currentUser").set(session);
  return request(app)
    .put("/api/me/password")
    .set(session)
    .send({ password, public_id: body.user?.public_id });
};

it("ends every earlier session, cookie and bearer, and its sockets", async () => {
  const bearer = await signUp();
  const cookie = await signInWithPassword(OLD_PASSWORD, "cookie");
  expect([await whoAmI(bearer), await whoAmI(cookie)]).toEqual([200, 200]);
  const disconnectSockets = jest.fn();
  const inRoom = jest.fn(() => ({ disconnectSockets }));
  setSocketIO({ in: inRoom } as never);

  const owner = await signInWithGoogle();

  expect([await whoAmI(bearer), await whoAmI(cookie)]).toEqual([401, 401]);
  expect(await whoAmI(owner)).toBe(200);
  expect(inRoom).toHaveBeenCalledWith(
    expect.stringMatching(/^user_connections_\d+$/),
  );
  expect(disconnectSockets).toHaveBeenCalledWith(true);
});

//* Redis may drop the list of a user's sessions when memory runs out, and keep the sessions
it("ends an earlier session even when the user's session list was lost", async () => {
  const squatter = await signUp();
  for (const key of redis.keys("user-sessions:")) await redis.del(key);

  const owner = await signInWithGoogle();

  expect(await whoAmI(squatter)).toBe(401);
  expect(await whoAmI(owner)).toBe(200);
});

it("opens no session for an old password that was checked just before", async () => {
  await signUp();
  jest.mocked(verifyPassword).mockImplementationOnce(async (...args) => {
    const isCorrect = await realHasher.verifyPassword(...args);
    await signInWithGoogle();
    return isCorrect;
  });

  const res = await request(app)
    .post("/api/signin")
    .send({ email: EMAIL, password: OLD_PASSWORD });

  expect(res.status).toBe(401);
  expect(res.body.code).toBe("INVALID_CREDENTIALS");
  expect(res.headers).not.toHaveProperty("set-cookie");
});

//* The request passes authentication, then waits for the account while a takeover holds it
it("registers no Push Device for a session that ended meanwhile", async () => {
  const squatter = await signUp();
  const [[{ id }]] = await dbPool.execute<RowDataPacket[]>(
    "SELECT id FROM users",
  );
  const takeover = await dbPool.getConnection();
  try {
    await takeover.beginTransaction();
    await takeover.execute("SELECT id FROM users WHERE id = ? FOR UPDATE", [
      id,
    ]);
    const registering = request(app)
      .put("/api/push/devices")
      .set(squatter)
      .send(pushDevice)
      .then((res) => res.status);
    await lockIsAwaited();
    await revokeSessionsForUser(Number(id));
    await takeover.commit();

    expect(await registering).toBe(401);
  } finally {
    await takeover.rollback();
    takeover.release();
  }
  const [devices] = await dbPool.execute<RowDataPacket[]>(
    "SELECT id FROM push_devices",
  );
  expect(devices).toEqual([]);
});

//* Signed in, but nobody can tell right now: the client should try again, not sign in
it("answers 503 when the session store fails while a Push Device registers", async () => {
  const session = await signUp();
  const get = redis.get.bind(redis);
  jest
    .spyOn(redis, "get")
    .mockImplementationOnce(get)
    .mockRejectedValueOnce(new Error("Redis connection lost"));

  const res = await request(app)
    .put("/api/push/devices")
    .set(session)
    .send(pushDevice);

  expect(res.status).toBe(503);
  expect(res.body.code).toBe("SERVICE_UNAVAILABLE");
});

it("takes nothing over when the owner's session can't open; the next sign-in does", async () => {
  await signUp();
  const google = () =>
    request(app)
      .post("/api/signin/google")
      .set("X-Session-Transport", "bearer")
      .send({ credential: "google-id-token" });
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest
    .spyOn(redis, "setEx")
    .mockRejectedValueOnce(new Error("Redis connection lost"));

  expect((await google()).status).toBe(500);
  const [[account]] = await dbPool.execute<RowDataPacket[]>(
    "SELECT google_id, password FROM users",
  );
  expect(account).toEqual({ google_id: null, password: expect.any(String) });

  const retried = await google();
  expect(retried.status).toBe(200);
  expect(retried.body.passwordRemoved).toBe(true);
});

it("signs nobody in when the takeover can't be saved", async () => {
  await signUp();
  const google = () =>
    request(app)
      .post("/api/signin/google")
      .send({ credential: "google-id-token" });
  jest.spyOn(console, "error").mockImplementation(() => {});
  // Every connection's commit; the pool makes a new object for each request
  const connection = await dbPool.getConnection();
  connection.release();
  const commit = jest
    .spyOn(Object.getPrototypeOf(connection) as PoolConnection, "commit")
    .mockRejectedValueOnce(new Error("Connection lost"));

  const failed = await google();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(failed.status).toBe(500);
  expect(failed.headers).not.toHaveProperty("set-cookie");
  expect(failed.body).not.toHaveProperty("token");

  const retried = await google();
  expect(retried.status).toBe(200);
  expect(retried.body.passwordRemoved).toBe(true);
});

it("lets the owner set a new password, which leaves the next sign-ins alone", async () => {
  await signUp();
  const owner = await signInWithGoogle();

  expect((await setPassword(owner, NEW_PASSWORD)).status).toBe(200);

  const byPassword = await signInWithPassword(NEW_PASSWORD);
  await signInWithGoogle();
  expect(await whoAmI(byPassword)).toBe(200);
});

describe("setting a password is refused", () => {
  it("in a session that was opened with a password", async () => {
    const res = await setPassword(await signUp(), NEW_PASSWORD);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PROVIDER_SIGNIN_REQUIRED");
  });

  //* POST /api/currentUser/update takes any session field but the role and user id (#257)
  it("in a password session that calls itself a provider's", async () => {
    const session = await signUp();
    const update = await request(app)
      .post("/api/currentUser/update")
      .set(session)
      .send({ updates: { provider: "google", providerSignInAt: START } });
    expect(update.status).toBe(200);

    const res = await setPassword(session, NEW_PASSWORD);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PROVIDER_SIGNIN_REQUIRED");
  });

  it("more than 10 minutes after the provider sign-in", async () => {
    const owner = await signInWithGoogle();
    now += 10 * 60 * 1000 + 1;

    const res = await setPassword(owner, NEW_PASSWORD);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PROVIDER_SIGNIN_REQUIRED");
  });

  //* A Settings tab left open while another tab signed in to a different account
  it("from a form that was shown to another account", async () => {
    const other = await openSession("/api/signup", {
      username: "other",
      email: "other@test.local",
      password: OLD_PASSWORD,
    });
    const { body } = await request(app).get("/api/currentUser").set(other);
    const owner = await signInWithGoogle();
    // A session may claim another public id (#257); the account decides
    const update = await request(app)
      .post("/api/currentUser/update")
      .set(owner)
      .send({ updates: { public_id: body.user.public_id } });
    expect(update.status).toBe(200);

    for (const public_id of [body.user.public_id, undefined]) {
      const res = await request(app)
        .put("/api/me/password")
        .set(owner)
        .send({ password: NEW_PASSWORD, public_id });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_REQUEST");
    }
    const [[account]] = await dbPool.execute<RowDataPacket[]>(
      "SELECT password FROM users WHERE email = ?",
      [EMAIL],
    );
    expect(account.password).toBeNull();
  });

  it("when it is too short", async () => {
    const res = await setPassword(await signInWithGoogle(), "short");

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
  });

  it("without a session", async () => {
    expect((await setPassword({}, NEW_PASSWORD)).status).toBe(401);
  });
});

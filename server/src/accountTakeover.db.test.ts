// A provider sign-in that takes over an unproven account (#392), through the real session
// store (in-memory Redis) and MySQL: who is still signed in afterwards, and who may set the
// next password. signinRoute.db.test.ts covers which account a sign-in ends up in.
import cookieParser from "cookie-parser";
import express, { NextFunction, Request, Response } from "express";
import { request } from "./testUtils/testApi";
import { errorMiddleware } from "./utils/errorHandler";
import { getCacheRedisClient } from "./utils/redis";
import { setSocketIO } from "./utils/socket";
import { closeDatabase, resetDb } from "./testUtils/db/reset";

jest.mock("./queue/queues", () => ({}));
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
  return { authRateLimiter: pass };
});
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
  app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/signup", (await import("./signup")).default);
  app.use("/api/signin", (await import("./signin")).default);
  app.use("/api/me", (await import("./me")).default);
  app.use("/api/currentUser", (await import("./currentUser")).default);
  app.use(errorMiddleware);
});

beforeEach(async () => {
  await resetDb();
  now = START;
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
const setPassword = (session: Record<string, string>, password: string) =>
  request(app).put("/api/me/password").set(session).send({ password });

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
  expect(inRoom).toHaveBeenCalledWith(expect.stringMatching(/^user_\d+$/));
  expect(disconnectSockets).toHaveBeenCalledWith(true);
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

  it("more than 10 minutes after the provider sign-in", async () => {
    const owner = await signInWithGoogle();
    now += 10 * 60 * 1000 + 1;

    const res = await setPassword(owner, NEW_PASSWORD);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PROVIDER_SIGNIN_REQUIRED");
  });

  //* Such a session gets its other timestamps on its next request, so it would look new
  it("in a session from before sessions had timestamps", async () => {
    const owner = await signInWithGoogle();
    const redis = getCacheRedisClient();
    const key = `session:${owner.Authorization.slice("Bearer ".length)}`;
    const {
      createdAt: _createdAt,
      renewedAt: _renewedAt,
      signedInAt: _signedInAt,
      ...legacy
    } = JSON.parse((await redis.get(key)) as string);
    await redis.setEx(key, 60 * 60, JSON.stringify(legacy));
    expect(await whoAmI(owner)).toBe(200);

    const res = await setPassword(owner, NEW_PASSWORD);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PROVIDER_SIGNIN_REQUIRED");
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

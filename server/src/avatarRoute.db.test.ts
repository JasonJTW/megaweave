// The avatar in the session (#257), through the routes, the real session store (in-memory
// Redis) and MySQL: only the avatar routes set it, and no route takes session fields as sent.
import type { Express, NextFunction, Request, Response } from "express";
import { request } from "./testUtils/testApi";
import { getCacheRedisClient } from "./utils/redis";
import type { FakeSessionRedis } from "./testUtils/fakeSessionRedis";
import { defaultImageStorage } from "./storage/ImageStorage";
import { rowLockAwaited } from "./testUtils/db/locks";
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
  return {
    ...jest.requireActual("./middleware/rateLimiter"),
    authRateLimiter: pass,
  };
});

type Session = Record<string, string>;
const CREDENTIALS = { email: "ann@test.local", password: "password-123" };
const redis = getCacheRedisClient() as unknown as FakeSessionRedis;
let app: Express;

beforeAll(async () => {
  process.env.GOOGLE_CLIENT_ID =
    process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
  const { createApp } = await import("./app");
  app = createApp({ corsOrigins: ["https://web.test"], enableHttps: false });
});
beforeEach(async () => {
  await resetDb();
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(defaultImageStorage, "delete").mockResolvedValue();
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

async function open(path: string, body: object): Promise<Session> {
  const res = await request(app)
    .post(path)
    .set("X-Session-Transport", "bearer")
    .send(body);
  expect(res.status).toBe(200);
  return { Authorization: `Bearer ${res.body.token}` };
}
const signUp = () => open("/api/signup", { username: "ann", ...CREDENTIALS });
const signIn = () => open("/api/signin", CREDENTIALS);

const me = async (session: Session) =>
  (await request(app).get("/api/currentUser").set(session)).body.user;

const avatar = (name: string) => ({
  key: `avatars/${name}.webp`,
  url: `https://images.test/avatars/${name}.webp`,
});
/** Uploads an avatar that the image storage saves as `name`. */
async function upload(
  session: Session,
  name: string,
  fields: Record<string, string> = {},
) {
  jest.spyOn(defaultImageStorage, "upload").mockResolvedValueOnce(avatar(name));
  const res = await request(app)
    .post("/api/avatar")
    .set(session)
    .field(fields)
    .attach("avatar", Buffer.from("image"), {
      filename: "avatar.webp",
      contentType: "image/webp",
    });
  expect(res.status).toBe(200);
}

it("shows an uploaded avatar in every session of the user", async () => {
  const laptop = await signUp();
  const phone = await signIn();

  await upload(laptop, "new");

  for (const session of [laptop, phone]) {
    expect(await me(session)).toMatchObject({
      avatar_url: "https://images.test/avatars/new.webp",
      avatar_key: "avatars/new.webp",
    });
  }
});

it("removes a deleted avatar from every session of the user", async () => {
  const laptop = await signUp();
  const phone = await signIn();
  await upload(laptop, "new");

  const res = await request(app).delete("/api/avatar").set(laptop);

  expect(res.status).toBe(200);
  for (const session of [laptop, phone]) {
    expect(await me(session)).toMatchObject({
      avatar_url: null,
      avatar_key: null,
    });
  }
});

it("deletes a removed picture even when the sessions can't be updated", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  const session = await signUp();
  await upload(session, "new");
  redis.beforeNextWrite(async () => {
    throw new Error("Redis connection lost");
  });

  const res = await request(app).delete("/api/avatar").set(session);

  expect(res.status).toBe(500);
  expect(defaultImageStorage.delete).toHaveBeenCalledWith(["avatars/new.webp"]);
});

it("keeps the later of two avatars uploaded at once", async () => {
  const session = await signUp();
  let second: Promise<void> | undefined;
  redis.beforeNextWrite(async () => {
    second = upload(session, "second");
    await Promise.race([second, rowLockAwaited()]);
  });

  await upload(session, "first");
  await second;

  expect((await me(session)).avatar_url).toBe(avatar("second").url);
});

describe("a session's identity is not the client's to set", () => {
  const forged = {
    public_id: "someone-else",
    username: "Someone Else",
    email: "someone@test.local",
  };

  it("has no route that merges fields into the session", async () => {
    const session = await signUp();
    const before = await me(session);

    const res = await request(app)
      .post("/api/currentUser/update")
      .set(session)
      .send({ updates: forged });

    expect(res.status).toBe(404);
    expect(await me(session)).toEqual(before);
  });

  it("ignores identity fields sent to the routes that do update it", async () => {
    const session = await signUp();
    const before = await me(session);

    await upload(session, "new", forged);
    const rename = await request(app)
      .post("/api/userprofile/custom_name")
      .set(session)
      .send({ ...forged, updates: forged, custom_name: "Ann Chen" });

    expect(rename.status).toBe(200);
    expect(await me(session)).toEqual({
      ...before,
      username: "Ann Chen",
      avatar_url: avatar("new").url,
      avatar_key: avatar("new").key,
    });
  });
});

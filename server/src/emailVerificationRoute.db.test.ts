// Proving the login email (#393, ADR 0017) through the routes, the real session store
// (in-memory Redis) and MySQL: what a new account may do before, and who can use the link.
import type { Express, NextFunction, Request, Response } from "express";
import type { RowDataPacket } from "mysql2";
import { request } from "./testUtils/testApi";
import dbPool from "./utils/db";
import { getCacheRedisClient } from "./utils/redis";
import type { FakeSessionRedis } from "./testUtils/fakeSessionRedis";
import { enqueueSendEmail } from "./queue/queues";
import { updateSessionsForUser } from "./session";
import { createEmailToken } from "./services/emailOwnership";
import { orgService } from "./services/orgService";
import { createPost, createUser } from "./testUtils/db/fixtures";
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
  // The routes' own limits are real, and off unless ENABLE_RATE_LIMIT_TEST is set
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

const PASSWORD = "password-123";
type Session = Record<string, string>;
let app: Express;
const WEB = "https://web.test";

beforeAll(async () => {
  process.env.GOOGLE_CLIENT_ID =
    process.env.GOOGLE_CLIENT_ID ?? "test-client-id";
  const { createApp } = await import("./app");
  app = createApp({ corsOrigins: [WEB], enableHttps: false });
});
beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  jest.mocked(enqueueSendEmail).mockResolvedValue(undefined);
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.ENABLE_RATE_LIMIT_TEST;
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
const signUp = (name = "ann", more: object = {}) =>
  open("/api/signup", {
    username: name,
    email: `${name}@test.local`,
    password: PASSWORD,
    ...more,
  });
const signIn = (name = "ann") =>
  open("/api/signin", { email: `${name}@test.local`, password: PASSWORD });

async function account(name = "ann") {
  const [[row]] = await dbPool.execute<RowDataPacket[]>(
    "SELECT * FROM users WHERE email = ?",
    [`${name}@test.local`],
  );
  return row;
}
const linkFor = async (name = "ann") =>
  createEmailToken((await account(name)).id, "verify-email");
const openLink = (session: Session, token: unknown) =>
  request(app).put("/api/me/email-verification").set(session).send({ token });
const status = async (session: Session) =>
  (await request(app).get("/api/currentUser").set(session)).body.user
    .email_status;

/** An account from before the rule. */
const makeExisting = () =>
  dbPool.execute("UPDATE users SET must_verify_email = 0");

const ACTIONS = [
  "/api/posts",
  "/api/posts/presigned-urls",
  "/api/comments",
  "/api/messages",
  "/api/messages/start",
  "/api/messages/presigned-urls",
  "/api/weaves",
];

it("keeps a new account from acting towards others until its link is opened", async () => {
  const session = await signUp();
  expect(enqueueSendEmail).toHaveBeenCalledWith({
    template: "verify-email",
    recipientId: (await account()).id,
  });
  expect(await status(session)).toBe("restricted");
  for (const path of ACTIONS) {
    const res = await request(app).post(path).set(session).send({});
    expect([path, res.status, res.body.code]).toEqual([
      path,
      403,
      "EMAIL_NOT_VERIFIED",
    ]);
  }

  expect((await openLink(session, await linkFor())).status).toBe(200);

  expect(await status(session)).toBe("verified");
  for (const path of ACTIONS) {
    const res = await request(app).post(path).set(session).send({});
    expect([path, res.body.code]).not.toEqual([path, "EMAIL_NOT_VERIFIED"]);
  }
});

it.each(["put", "post"] as const)(
  "changes and announces nothing for a refused like (%s)",
  async (method) => {
    const author = await createUser("author");
    const post = await createPost(author);
    const session = await signUp();
    const likes = async () => {
      const [[row]] = await dbPool.execute<RowDataPacket[]>(
        `SELECT likes_count, (SELECT COUNT(*) FROM post_likes) AS likes,
                (SELECT COUNT(*) FROM notifications) AS notifications
         FROM posts WHERE id = ?`,
        [post.id],
      );
      return row;
    };
    const before = await likes();

    const like = request(app)[method](`/api/posts/${post.publicId}/like`);
    const res = await like.set(session).send({ liked: true });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("EMAIL_NOT_VERIFIED");
    expect(await likes()).toEqual(before);
  },
);

it("asks the database, whatever the session says", async () => {
  const session = await signUp();
  await updateSessionsForUser((await account()).id, {
    email_status: "verified",
  });
  expect(await status(session)).toBe("verified");

  const res = await request(app).post("/api/posts").set(session).send({});

  expect(res.body.code).toBe("EMAIL_NOT_VERIFIED");
});

it("only reminds an account from before the rule", async () => {
  await signUp();
  await makeExisting();
  const session = await signIn();

  expect(await status(session)).toBe("unverified");
  const res = await request(app).post("/api/posts").set(session).send({});
  expect(res.body.code).not.toBe("EMAIL_NOT_VERIFIED");
});

it("signs up in the page's language, and without the email queue", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.mocked(enqueueSendEmail).mockRejectedValue(new Error("queue offline"));

  await signUp("ann", { locale: "en" });
  await signUp("ben");

  expect((await account("ann")).locale).toBe("en");
  expect((await account("ben")).locale).toBe("zh-TW");
});

it("sends the link also when signing in to the new account fails", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  const redis = getCacheRedisClient() as unknown as FakeSessionRedis;
  jest.spyOn(redis, "setEx").mockRejectedValueOnce(new Error("Redis is down"));

  const res = await request(app)
    .post("/api/signup")
    .send({ username: "ann", email: "ann@test.local", password: PASSWORD });

  expect(res.status).toBe(500);
  expect(enqueueSendEmail).toHaveBeenCalledWith({
    template: "verify-email",
    recipientId: (await account()).id,
  });
});

it("tells a session from before the rule how its account stands", async () => {
  const session = await signUp();
  await makeExisting();
  const redis = getCacheRedisClient() as unknown as FakeSessionRedis;
  for (const key of redis.keys("session:")) {
    const stored = JSON.parse((await redis.get(key))!) as object;
    await redis.setEx(
      key,
      60,
      JSON.stringify({ ...stored, email_status: undefined }),
    );
  }

  expect(await status(session)).toBe("unverified");
  await openLink(session, await linkFor());
  expect(await status(session)).toBe("verified");
});

//* Otherwise a page could sign its visitor in to an account someone made with the visitor's
//* address, and the visitor's own click on the link would verify it for them
it.each(["/api/signin", "/api/signup"])(
  "signs nobody in from another site (%s)",
  async (path) => {
    await signUp("ann");
    const post = (origin: string) =>
      request(app)
        .post(path)
        .set("Origin", origin)
        .type("form")
        .send({
          username: "eve",
          email: path === "/api/signin" ? "ann@test.local" : "eve@test.local",
          password: PASSWORD,
        });

    for (const origin of ["https://evil.test", "null"]) {
      const res = await post(origin);
      expect([res.status, res.body.code]).toEqual([403, "FORBIDDEN"]);
      expect(res.headers).not.toHaveProperty("set-cookie");
    }
    expect((await post(WEB)).status).toBe(200);
  },
);

describe("the link", () => {
  it("counts in every session of the account, and can be opened twice", async () => {
    const phone = await signUp();
    const laptop = await signIn();
    const token = await linkFor();

    //* Redis failing after the check must not leave a session behind
    const redis = getCacheRedisClient() as unknown as FakeSessionRedis;
    jest.spyOn(redis, "eval").mockRejectedValue(new Error("Redis is down"));

    expect((await openLink(phone, token)).status).toBe(200);
    expect(await status(phone)).toBe("verified");
    expect(await status(laptop)).toBe("verified");
    expect((await openLink(laptop, token)).status).toBe(200);
  });

  //* Whoever signed up with someone else's address must not be helped by its owner
  it("does nothing for someone signed in to another account, or nobody", async () => {
    await signUp("ann");
    const ben = await signUp("ben");
    const token = await linkFor("ann");

    const res = await openLink(ben, token);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("EMAIL_LINK_INVALID");
    expect((await openLink({}, token)).status).toBe(401);
    expect((await account("ann")).email_verified_at).toBeNull();
    expect((await account("ben")).email_verified_at).toBeNull();
  });

  it("says so when a verified account opens another one's link", async () => {
    await signUp("ann");
    const ben = await signUp("ben");
    expect((await openLink(ben, await linkFor("ben"))).status).toBe(200);

    const res = await openLink(ben, await linkFor("ann"));

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("EMAIL_LINK_INVALID");
    expect((await account("ann")).email_verified_at).toBeNull();
  });

  it("stops working after 24 hours, and never works when made up", async () => {
    const session = await signUp();
    const token = await linkFor();
    await dbPool.execute(
      "UPDATE email_tokens SET expires_at = NOW() - INTERVAL 1 SECOND",
    );

    for (const wrong of [token, "0".repeat(64), "short", undefined]) {
      const res = await openLink(session, wrong);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("EMAIL_LINK_INVALID");
    }
    expect((await account()).email_verified_at).toBeNull();
  });

  it("is deleted some time after it expired, whoever gets the next one", async () => {
    await signUp("ann");
    await signUp("ben");
    await linkFor("ann");
    await dbPool.execute(
      "UPDATE email_tokens SET expires_at = NOW() - INTERVAL 1 SECOND",
    );

    await linkFor("ben");

    const [rows] = await dbPool.execute<RowDataPacket[]>(
      "SELECT user_id FROM email_tokens",
    );
    expect(rows).toEqual([{ user_id: (await account("ben")).id }]);
  });

  it("is not kept readable in the database", async () => {
    await signUp();
    const token = await linkFor();

    const [[row]] = await dbPool.execute<RowDataPacket[]>(
      "SELECT * FROM email_tokens",
    );
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it("is sent again on request, but not to a verified account", async () => {
    const session = await signUp();
    jest.mocked(enqueueSendEmail).mockClear();
    const again = () =>
      request(app).post("/api/me/email-verification").set(session);

    const first = await again();
    expect([first.status, first.body]).toEqual([202, { sent: true }]);
    expect(enqueueSendEmail).toHaveBeenCalledTimes(1);
    await openLink(session, await linkFor());
    const second = await again();
    expect([second.status, second.body]).toEqual([202, { sent: false }]);
    expect(enqueueSendEmail).toHaveBeenCalledTimes(1);
  });
});

it("lets only an account with a proven email be added to an organisation", async () => {
  const session = await signUp();
  const createOrg = () =>
    orgService.createOrganization({
      name: "Campus",
      publisherDisplay: "org",
      isDemo: false,
      autoReleaseEnabled: false,
      autoReleaseDays: 14,
      orgAdminEmail: "ann@test.local",
    });
  const refused = { code: "ORG_MEMBER_EMAIL_NOT_VERIFIED" };
  await expect(createOrg()).rejects.toMatchObject(refused);
  await makeExisting(); // reminded only, but no exception here
  await expect(createOrg()).rejects.toMatchObject(refused);

  await openLink(session, await linkFor());

  await expect(createOrg()).resolves.toMatchObject({
    orgAdmins: [{ email: "ann@test.local" }],
  });
});

it("sends an account three links in 10 minutes, whatever session asks", async () => {
  process.env.ENABLE_RATE_LIMIT_TEST = "true";
  const phone = await signUp("ann");
  const laptop = await signIn("ann");
  const other = await signUp("ben");
  jest.mocked(enqueueSendEmail).mockClear();
  const again = async (session: Session) =>
    (await request(app).post("/api/me/email-verification").set(session)).status;

  expect(await again(phone)).toBe(202);
  expect(await again(laptop)).toBe(202);
  expect(await again(phone)).toBe(202);
  expect(await again(laptop)).toBe(429);
  expect(enqueueSendEmail).toHaveBeenCalledTimes(3);
  expect(await again(other)).toBe(202);
});

describe("a first Google sign-in", () => {
  const google = () =>
    request(app)
      .post("/api/signin/google")
      .set("X-Session-Transport", "bearer")
      .send({ credential: "google-id-token" });

  it("leaves the password of an account that verified its email", async () => {
    const session = await signUp();
    await openLink(session, await linkFor());

    const res = await google();

    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("passwordRemoved");
    expect((await account()).password).not.toBeNull();
    await signIn();
    expect(await status(session)).toBe("verified");
  });

  //* The request passed authentication before the takeover ended its session
  it("lets the previous holder's request in flight do nothing", async () => {
    const squatter = await signUp();
    const redis = getCacheRedisClient() as unknown as FakeSessionRedis;
    const isMember = redis.sIsMember.bind(redis);
    jest.spyOn(redis, "sIsMember").mockImplementationOnce(async (...args) => {
      const wasSignedIn = await isMember(...args);
      expect((await google()).body.passwordRemoved).toBe(true);
      return wasSignedIn;
    });

    const res = await request(app).post("/api/posts").set(squatter).send({});

    expect([res.status, res.body.code]).toEqual([401, "UNAUTHENTICATED"]);
  });

  it("takes over one that did not, and counts as proof", async () => {
    await signUp();

    const res = await google();

    expect(res.body.passwordRemoved).toBe(true);
    expect(await status({ Authorization: `Bearer ${res.body.token}` })).toBe(
      "verified",
    );
  });
});

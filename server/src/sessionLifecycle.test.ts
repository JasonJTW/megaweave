import { asyncHandler } from "./utils/asyncHandler";
// Session 生命週期（HTTP seam）：真的 requireAuth / optionalAuth + 真的 session.ts，
// 只把 Redis 換成 in-memory fake，時間用 Date.now spy 控制。
// 瀏覽器用一個會依 Max-Age 過期的 cookie jar 模擬。
import express, { NextFunction, Request, Response } from "express";
import cookieParser from "cookie-parser";
import { request } from "./testUtils/testApi";
import type { Response as TestResponse } from "./testUtils/testApi";
import { FakeSessionRedis } from "./testUtils/fakeSessionRedis";
import {
  createUserSession,
  sendSession,
  getUserFromHandshake,
  removeUserSession,
  updateSessionsForUser,
} from "./session";
import { optionalAuth, requireAuth } from "./middleware/auth";
import { errorMiddleware } from "./utils/errorHandler";
import { logRequest } from "./utils/requestLog";
import currentUserRouter from "./currentUser";
import userprofileRouter from "./userprofile";
import dbPool from "./utils/db";
import type { UserSession } from "./schema";

jest.mock("./utils/requestLog", () => ({
  ...jest.requireActual("./utils/requestLog"),
  logRequest: jest.fn(),
}));

jest.mock("./utils/redis", () => {
  const { FakeSessionRedis: Fake } = jest.requireActual(
    "./testUtils/fakeSessionRedis",
  );
  const fake = new Fake();
  return {
    __fake: fake,
    getCacheRedisClient: () => fake,
    connectRedis: async () => {
      if (fake.down) throw new Error("Redis connection lost");
    },
    isRedisConnected: () => !fake.down,
  };
});

jest.mock("./utils/db", () => ({
  query: jest.fn(),
  execute: jest.fn(),
  getConnection: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const redis: FakeSessionRedis = require("./utils/redis").__fake;

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 0, 1);
let now = START;
jest.spyOn(Date, "now").mockImplementation(() => now);
const advanceDays = (days: number) => {
  now += days * DAY;
};

const alice: UserSession = {
  userId: 7,
  role: "user",
  username: "alice",
  email: "alice@example.com",
  public_id: "pub-alice",
  joined_at: new Date("2025-01-01T00:00:00Z"),
  email_status: "verified",
};

//* 依 Set-Cookie 更新、並依 Max-Age 自動過期的瀏覽器 cookie jar
class CookieJar {
  private cookies = new Map<string, { value: string; expiresAt: number }>();

  absorb(res: TestResponse) {
    const header = res.headers["set-cookie"] as unknown as string[] | undefined;
    for (const line of header ?? []) {
      const [pair, ...attrs] = line.split(";").map((s) => s.trim());
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq);
      const value = decodeURIComponent(pair.slice(eq + 1));
      let expiresAt = Infinity;
      for (const attr of attrs) {
        const [k, v] = attr.split("=");
        if (k.toLowerCase() === "max-age") expiresAt = now + Number(v) * 1000;
        else if (k.toLowerCase() === "expires" && expiresAt === Infinity)
          expiresAt = new Date(v).getTime();
      }
      if (expiresAt <= now) this.cookies.delete(name);
      else this.cookies.set(name, { value, expiresAt });
    }
  }

  get(name: string) {
    const c = this.cookies.get(name);
    if (!c || c.expiresAt <= now) return undefined;
    return c.value;
  }

  /** 剩下幾天過期（給斷言用） */
  daysLeft(name: string) {
    const c = this.cookies.get(name);
    return c ? (c.expiresAt - now) / DAY : undefined;
  }

  set(name: string, value: string) {
    this.cookies.set(name, { value, expiresAt: Infinity });
  }

  header() {
    return [...this.cookies.entries()]
      .filter(([, c]) => c.expiresAt > now)
      .map(([k, c]) => `${k}=${encodeURIComponent(c.value)}`)
      .join("; ");
  }
}

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/currentUser", currentUserRouter);
  app.use("/api/userprofile", userprofileRouter);
  app.post(
    "/login",
    asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
      try {
        const sessionId = await createUserSession(signingIn);
        const token = sendSession({ sessionId, user: signingIn }, req, res);
        return token ? res.json({ token }) : res.sendStatus(204);
      } catch (error) {
        return next(error);
      }
    }),
  );
  app.post(
    "/logout",
    asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
      try {
        await removeUserSession(req, res);
        return res.sendStatus(204);
      } catch (error) {
        return next(error);
      }
    }),
  );
  app.post(
    "/rename",
    requireAuth,
    asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
      try {
        await updateSessionsForUser(req.user!.userId, {
          username: "alice-renamed",
        });
        return res.sendStatus(204);
      } catch (error) {
        return next(error);
      }
    }),
  );
  app.get("/me", requireAuth, (req: Request, res: Response) => {
    res.json({ user: req.user });
  });
  app.get("/maybe", optionalAuth, (req: Request, res: Response) => {
    res.json({ user: req.user ?? null });
  });
  app.use(errorMiddleware);
  return app;
}

async function send(
  jar: CookieJar,
  method: "get" | "post",
  path: string,
  body?: object,
) {
  const req = request(makeApp())[method](path).set("Cookie", jar.header());
  const res = await (body ? req.send(body) : req);
  jar.absorb(res);
  return res;
}

//* The user the fake /login signs in
let signingIn = alice;

async function signedInBrowser(user = alice) {
  signingIn = user;
  const jar = new CookieJar();
  await send(jar, "post", "/login");
  return jar;
}

beforeEach(() => {
  jest.clearAllMocks();
  now = START;
  signingIn = alice;
  redis.down = false;
  for (const key of redis.keys("")) void redis.del(key);
});

describe("session 在 Redis 消失時", () => {
  it("瀏覽器帶著 cookie 但 Redis 沒有這個 session：回 401 並清掉 session-id 和 user-role", async () => {
    const jar = await signedInBrowser();
    for (const key of redis.keys("session:")) await redis.del(key);

    const res = await send(jar, "get", "/me");

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("UNAUTHENTICATED");
    expect(jar.get("session-id")).toBeUndefined();
    expect(jar.get("user-role")).toBeUndefined();
  });

  //* Redis 記憶體不足時可能先丟掉 userId 索引。「登出所有裝置」靠它，所以沒列在上面的 session 不算數
  it("userId 索引被 Redis 丟掉時，HTTP 和 Socket.IO 都要重新登入，之後的新 session 可以用", async () => {
    const jar = await signedInBrowser();
    const cookies = { "session-id": jar.get("session-id") };
    expect(await getUserFromHandshake(cookies, null)).not.toBe(null);
    await redis.del(`user-sessions:${alice.userId}`);

    const again = await signedInBrowser();

    expect(await getUserFromHandshake(cookies, null)).toBe(null);
    expect((await send(jar, "get", "/me")).status).toBe(401);
    expect(jar.get("session-id")).toBeUndefined();
    expect((await send(again, "get", "/me")).status).toBe(200);
  });

  it("Redis 連線失敗：回 503，cookie 保留，Redis 恢復後原本的 session 還能用", async () => {
    const jar = await signedInBrowser();
    redis.down = true;

    const outage = await send(jar, "get", "/me");

    expect(outage.status).toBe(503);
    //* Not null: the socket has to know that this says nothing about the session
    await expect(
      getUserFromHandshake({ "session-id": jar.get("session-id") }, null),
    ).rejects.toThrow();
    expect(outage.body.code).toBe("SERVICE_UNAVAILABLE");
    expect(jar.get("session-id")).toBeDefined();
    expect(jar.get("user-role")).toBe("user");

    redis.down = false;
    const recovered = await send(jar, "get", "/me");
    expect(recovered.status).toBe(200);
    expect(recovered.body.user.userId).toBe(alice.userId);
  });
});

describe("滑動續期：閒置 14 天", () => {
  it("過了一半（7 天）之後再使用，會續成從現在起 14 天", async () => {
    const jar = await signedInBrowser();

    advanceDays(8);
    expect((await send(jar, "get", "/me")).status).toBe(200);
    expect(jar.daysLeft("session-id")).toBe(14);
    expect(jar.daysLeft("user-role")).toBe(14);

    advanceDays(13); // 距離登入 21 天，距離上次使用 13 天
    const res = await send(jar, "get", "/me");
    expect(res.status).toBe(200);
    expect(res.body.user.userId).toBe(alice.userId);
  });

  it("還沒過一半就使用，不重寫 Redis 也不重送 cookie", async () => {
    const jar = await signedInBrowser();

    advanceDays(6);
    const res = await send(jar, "get", "/me");

    expect(res.status).toBe(200);
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(jar.daysLeft("session-id")).toBe(8);
  });

  it("14 天都沒使用：瀏覽器 cookie 和 Redis session 都過期，回 401", async () => {
    const jar = await signedInBrowser();

    advanceDays(14);
    const res = await send(jar, "get", "/me");

    expect(res.status).toBe(401);
    expect(redis.keys("session:")).toHaveLength(0);
  });
});

describe("絕對逾時：登入滿 30 天", () => {
  it("一直有在用也只能撐到登入後 30 天，最後一次續期不會超過這個上限", async () => {
    const jar = await signedInBrowser();

    for (const day of [7, 14, 21, 28]) {
      advanceDays(7);
      expect({ day, status: (await send(jar, "get", "/me")).status }).toEqual({
        day,
        status: 200,
      });
    }
    expect(jar.daysLeft("session-id")).toBe(2);
    expect(jar.daysLeft("user-role")).toBe(2);

    advanceDays(2);
    expect((await send(jar, "get", "/me")).status).toBe(401);
    expect(redis.keys("session:")).toHaveLength(0);
  });
});

describe("更新 session 內容（例如改暱稱）", () => {
  it("改完之後 session 照常可用，而且不會重設登入 30 天的期限", async () => {
    const jar = await signedInBrowser();

    advanceDays(10);
    expect((await send(jar, "post", "/rename")).status).toBe(204);
    const me = await send(jar, "get", "/me");
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe("alice-renamed");

    advanceDays(7); // 第 17 天
    expect((await send(jar, "get", "/me")).status).toBe(200);
    advanceDays(13); // 第 30 天
    expect((await send(jar, "get", "/me")).status).toBe(401);
  });
});

//* 2026-11-10 以前的格式
it("沒有時間戳的 session 視為無效，HTTP 和 Socket.IO 都一樣", async () => {
  await redis.setEx("session:abc123", 60, JSON.stringify(alice));
  await redis.sAdd(`user-sessions:${alice.userId}`, "abc123");
  const jar = new CookieJar();
  jar.set("session-id", "abc123");

  expect(await getUserFromHandshake({ "session-id": "abc123" }, null)).toBe(
    null,
  );
  expect((await send(jar, "get", "/me")).status).toBe(401);
});

describe("user-role cookie 跟著 session 走", () => {
  it("cookie 的 role 跟 session 不一致時（過時或被改過），改回 session 的 role，到期日不變", async () => {
    const jar = await signedInBrowser();
    advanceDays(2);
    jar.set("user-role", "admin");

    const res = await send(jar, "get", "/me");

    expect(res.status).toBe(200);
    expect(jar.get("user-role")).toBe("user");
    expect(jar.daysLeft("user-role")).toBe(12);
  });
});

describe("updateSessionsForUser：更新某個 user 在所有裝置上的 session", () => {
  it("兩台裝置都登入時，兩個 session 都換成新 role，下一個請求 user-role cookie 也跟著更新", async () => {
    const laptop = await signedInBrowser();
    const phone = await signedInBrowser();

    const updated = await updateSessionsForUser(alice.userId, {
      role: "admin",
    });

    expect(updated).toBe(2);
    for (const jar of [laptop, phone]) {
      const me = await send(jar, "get", "/me");
      expect(me.body.user.role).toBe("admin");
      expect(jar.get("user-role")).toBe("admin");
    }
  });

  it("已登出或已過期的 session 不會被更新，也不會被計數", async () => {
    const loggedOut = await signedInBrowser();
    await send(loggedOut, "post", "/logout");
    await signedInBrowser(); // 這台之後閒置到過期
    advanceDays(10);
    const active = await signedInBrowser();
    advanceDays(5); // 第 15 天：第二台已閒置 15 天

    expect(await updateSessionsForUser(alice.userId, { role: "admin" })).toBe(
      1,
    );
    expect((await send(active, "get", "/me")).body.user.role).toBe("admin");
  });

  it("其中一筆 session 資料壞掉時跳過它，其他 session 照樣更新", async () => {
    await signedInBrowser();
    const phone = await signedInBrowser();
    const [firstKey] = redis.keys("session:");
    await redis.setEx(firstKey, 60, "not json");

    expect(await updateSessionsForUser(alice.userId, { role: "admin" })).toBe(
      1,
    );
    expect((await send(phone, "get", "/me")).body.user.role).toBe("admin");
  });

  it("寫回之前同一筆 session 被別的更新改過：重讀後再寫，兩邊的修改都保留", async () => {
    const jar = await signedInBrowser();
    redis.beforeNextWrite(async () => {
      await updateSessionsForUser(alice.userId, { username: "alice-renamed" });
    });

    expect(await updateSessionsForUser(alice.userId, { role: "admin" })).toBe(
      1,
    );

    const me = await send(jar, "get", "/me");
    expect(me.body.user).toMatchObject({
      role: "admin",
      username: "alice-renamed",
    });
  });
});

describe("同時寫入同一筆 session", () => {
  it("續期讀完之後、寫回之前有人改了 role：續期不會把新 role 蓋回舊值", async () => {
    const jar = await signedInBrowser();
    advanceDays(8); // 這次請求會續期
    redis.beforeNextWrite(async () => {
      await updateSessionsForUser(alice.userId, { role: "admin" });
    });

    expect((await send(jar, "get", "/me")).status).toBe(200);

    const next = await send(jar, "get", "/me");
    expect(next.body.user.role).toBe("admin");
    expect(jar.get("user-role")).toBe("admin");
  });
});

describe("暱稱：MySQL 是正式來源，session 是快取", () => {
  it("在一台裝置改暱稱，另一台裝置的 /api/currentUser 也拿到新暱稱", async () => {
    (dbPool.query as jest.Mock).mockResolvedValue([{ affectedRows: 1 }]);
    const laptop = await signedInBrowser();
    const phone = await signedInBrowser();

    const rename = await send(laptop, "post", "/api/userprofile/custom_name", {
      custom_name: "Alice Chen ",
    });

    expect(rename.status).toBe(200);
    const me = await send(phone, "get", "/api/currentUser");
    expect(me.body.user.username).toBe("Alice Chen");
  });

  it("改成兩個字的暱稱後，現有 session 會同步，也能重新登入", async () => {
    (dbPool.query as jest.Mock).mockResolvedValue([{ affectedRows: 1 }]);
    const jar = await signedInBrowser();

    await send(jar, "post", "/api/userprofile/custom_name", {
      custom_name: "語歡",
    });
    const me = await send(jar, "get", "/api/currentUser");
    expect(me.body.user.username).toBe("語歡");

    const again = await signedInBrowser({ ...alice, username: "語歡" });
    const meAgain = await send(again, "get", "/api/currentUser");
    expect(meAgain.body.user.username).toBe("語歡");
  });

  it("/api/currentUser 只讀 session，不查 MySQL", async () => {
    const jar = await signedInBrowser();

    const me = await send(jar, "get", "/api/currentUser");

    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe(alice.username);
    expect(dbPool.query).not.toHaveBeenCalled();
    expect(dbPool.execute).not.toHaveBeenCalled();
  });
});

//* Native app：token 存在 Keychain，每個請求帶 Authorization: Bearer，沒有 cookie jar
async function signedInApp() {
  const res = await request(makeApp())
    .post("/login")
    .set("X-Session-Transport", "bearer");
  expect(res.headers["set-cookie"]).toBeUndefined();
  return res.body.token as string;
}

function sendAsApp(token: string, method: "get" | "post", path: string) {
  const agent = request(makeApp());
  return agent[method](path).set("Authorization", `Bearer ${token}`);
}

describe("native app 用 Authorization: Bearer 帶 session", () => {
  it("登入時要求 bearer：回應內容拿到 token、不設 cookie，之後用 header 就能通過 requireAuth", async () => {
    const token = await signedInApp();

    expect(token).toMatch(/^[0-9a-f]{1024}$/);
    const res = await sendAsApp(token, "get", "/me");
    expect(res.status).toBe(200);
    expect(res.body.user.userId).toBe(alice.userId);
  });

  it("瀏覽器登入不會在回應內容拿到 token（只有 httpOnly cookie）", async () => {
    const res = await request(makeApp()).post("/login");

    expect(res.status).toBe(204);
    expect(res.body).toEqual({});
  });

  it("滑動續期一樣有效，但只延長 Redis 的期限，不送 Set-Cookie", async () => {
    const token = await signedInApp();

    advanceDays(8);
    const renewed = await sendAsApp(token, "get", "/me");
    expect(renewed.status).toBe(200);
    expect(renewed.headers["set-cookie"]).toBeUndefined();

    advanceDays(13); // 距離登入 21 天，距離上次使用 13 天
    expect((await sendAsApp(token, "get", "/me")).status).toBe(200);
  });

  it("用 header 登出後 token 立刻失效，登出的回應也不帶 Set-Cookie", async () => {
    const token = await signedInApp();

    const logout = await sendAsApp(token, "post", "/logout");
    expect(logout.status).toBe(204);
    expect(logout.headers["set-cookie"]).toBeUndefined();

    const res = await sendAsApp(token, "get", "/me");
    expect(res.status).toBe(401);
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("改暱稱這類 session 更新也認 header", async () => {
    const token = await signedInApp();

    expect((await sendAsApp(token, "post", "/rename")).status).toBe(204);
    const res = await sendAsApp(token, "get", "/me");
    expect(res.body.user.username).toBe("alice-renamed");
  });

  it("不是 session id 格式的 bearer（例如 fb-mirror token）不會被當成登入", async () => {
    await signedInApp();

    const res = await sendAsApp("mirror.token-value", "get", "/maybe");
    expect(res.body.user).toBeNull();
  });
});

describe("同時帶 cookie 和 bearer：HTTP 和 Socket.IO 都以 cookie 為準", () => {
  async function twoSessions() {
    const browser = await signedInBrowser(); // 瀏覽器的 session（cookie）
    const appToken = await signedInApp(); // app 的另一個 session（token）
    return { cookie: browser.get("session-id")!, appToken };
  }

  it("HTTP：cookie 有效時忽略 token；cookie 失效時也不改用 token", async () => {
    const { cookie, appToken } = await twoSessions();
    const both = (c: string) =>
      request(makeApp())
        .get("/maybe")
        .set("Cookie", `session-id=${c}`)
        .set("Authorization", `Bearer ${appToken}`);

    expect((await both(cookie)).body.user.userId).toBe(alice.userId);
    expect((await both("f".repeat(1024))).body.user).toBeNull();
  });

  it("Socket.IO handshake：選擇規則跟 HTTP 一樣", async () => {
    const { cookie, appToken } = await twoSessions();

    await expect(
      getUserFromHandshake({ "session-id": cookie }, "f".repeat(1024)),
    ).resolves.toMatchObject({ userId: alice.userId });
    await expect(
      getUserFromHandshake({ "session-id": "f".repeat(1024) }, appToken),
    ).resolves.toBeNull();
    await expect(getUserFromHandshake({}, appToken)).resolves.toMatchObject({
      userId: alice.userId,
    });
    await expect(getUserFromHandshake({}, "not-a-session")).resolves.toBeNull();
  });
});

describe("the log of a sign-in", () => {
  it("names the account and the provider, and neither the session nor the email", async () => {
    jest.mocked(logRequest).mockClear();

    await request(makeApp()).post("/login");

    expect(logRequest).toHaveBeenCalledTimes(1);
    expect(logRequest).toHaveBeenCalledWith(
      "info",
      "auth.succeeded",
      expect.anything(),
      expect.anything(),
      { userId: signingIn.userId, provider: signingIn.provider },
    );
  });
});

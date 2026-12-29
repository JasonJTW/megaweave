import { z } from "zod";
import { UserSession } from "./schema";
import crypto from "crypto";
import {
  getCacheRedisClient,
  connectRedis,
  isRedisConnected,
} from "./utils/redis";
import { CookieOptions, Request, Response } from "express";
import { sessionSchema } from "./schema";
import { COMPARE_AND_SET_SCRIPT } from "./utils/sessionScripts";
import { logRequest } from "./utils/requestLog";
import { getSocketIO, userConnectionsRoom } from "./utils/socket";
import dotenv from "dotenv";
dotenv.config();

const DAY_SECONDS = 60 * 60 * 24;
//* 閒置逾時：14 天沒用就失效；用過一半（7 天）之後再使用就續成從現在起 14 天
const IDLE_TIMEOUT_SECONDS = DAY_SECONDS * 14;
const RENEW_AFTER_MS = (IDLE_TIMEOUT_SECONDS / 2) * 1000;
//* 絕對逾時：不管多常使用，登入滿 30 天就要重新登入（續期不會超過這個期限）
const ABSOLUTE_TIMEOUT_MS = DAY_SECONDS * 30 * 1000;
const COOKIE_SESSION_KEY = process.env.COOKIE_SESSION_KEY || "session-id";
const REDIS_SESSION_KEY = process.env.REDIS_SESSION_KEY || "session";
const ROLE_SESSION_KEY = process.env.ROLE_SESSION_KEY || "user-role";
const COOKIE_DOMAIN = process.env.COOKIE_DOMAIN!;

//* userId → 這個 user 所有 sessionId 的 Redis Set。session 只有列在這裡才有效（readSession），
//* 所以刪掉整個 Set 就等於登出所有裝置，Redis 因記憶體不足丟掉它時也只會讓人重新登入。
//* 成員可能指向已過期的 session，改 role 時順手清掉。
const userSessionsKey = (userId: number) => `user-sessions:${userId}`;

if (
  !process.env.COOKIE_SESSION_KEY ||
  !process.env.REDIS_SESSION_KEY ||
  !process.env.ROLE_SESSION_KEY
) {
  console.warn(
    "⚠️ Warning: Some session-related environment variables are missing. Using default values.",
  );
}

const redisClient = getCacheRedisClient();

// ✅ 自定義錯誤類別
export class SessionError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message);
    this.name = "SessionError";
  }
}

export class RedisConnectionError extends SessionError {
  constructor(message: string = "Failed to connect to Redis") {
    super(message, "REDIS_CONNECTION_ERROR");
    this.name = "RedisConnectionError";
  }
}

export class UpdateSessionError extends SessionError {
  constructor(message: string) {
    super(message, "UPDATE_SESSION_ERROR");
    this.name = "UpdateSessionError";
  }
}

function setCookie(
  res: Response,
  name: string,
  value: string,
  maxAgeSeconds: number,
) {
  res.cookie(name, value, {
    maxAge: maxAgeSeconds * 1000,
    expires: new Date(Date.now() + maxAgeSeconds * 1000),
    secure: true,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    domain: COOKIE_DOMAIN,
  });
}

// 供 Middleware 讀取的 role cookie (httpOnly: false 以便伺服器端 Edge Runtime 讀取)
// 不含敏感資料，真正的身份驗證仍由 Redis session 處理
function setRoleCookie(res: Response, role: string, maxAgeSeconds: number) {
  res.cookie("user-role", role, {
    maxAge: maxAgeSeconds * 1000,
    expires: new Date(Date.now() + maxAgeSeconds * 1000),
    secure: true,
    httpOnly: false, // Middleware (Edge Runtime) 需要能讀取這個 Cookie
    sameSite: "lax",
    path: "/",
    domain: COOKIE_DOMAIN,
  });
}

function setSessionCookies(
  res: Response,
  sessionId: string,
  role: string,
  maxAgeSeconds: number,
) {
  //* Store session ID in cookie
  setCookie(res, COOKIE_SESSION_KEY, sessionId, maxAgeSeconds);
  //* Store role in a separate cookie for Middleware to read without API call
  setRoleCookie(res, role, maxAgeSeconds);
}

//* The same session id travels two ways. Browsers keep it in the httpOnly cookie, which
//* page scripts cannot read. Native apps keep it in the OS keychain and send
//* `Authorization: Bearer <id>`, because a cookie jar would bind them to browser rules
//* (Secure, Domain) they cannot satisfy. Both resolve to the same Redis session.
type SessionTransport = "cookie" | "bearer";

//* createUserSession emits session ids as 1024 lowercase hex chars; any other bearer value
//* (e.g. the fb-mirror token on /api/mirror) is not a session id and is ignored
const SESSION_ID_PATTERN = /^[0-9a-f]{1,1024}$/i;

function parseSessionToken(token: unknown): string | null {
  return typeof token === "string" && SESSION_ID_PATTERN.test(token)
    ? token.toLowerCase()
    : null;
}

//* The one place that decides which credential identifies a request, for HTTP and
//* Socket.IO alike: the cookie wins when a client carries both
function selectSessionId(
  cookie: string | undefined,
  bearerToken: unknown,
): { sessionId: string; transport: SessionTransport } | null {
  if (cookie) return { sessionId: cookie, transport: "cookie" };
  const sessionId = parseSessionToken(bearerToken);
  return sessionId ? { sessionId, transport: "bearer" } : null;
}

function readSessionId(
  req: Request,
): { sessionId: string; transport: SessionTransport } | null {
  const [scheme, token] = (req.headers.authorization ?? "").split(" ");
  return selectSessionId(
    req.cookies?.[COOKIE_SESSION_KEY],
    scheme?.toLowerCase() === "bearer" ? token : undefined,
  );
}

//* A sign-in request opts into a bearer token with `X-Session-Transport: bearer`;
//* everything else (the web client) gets cookies, so browsers never see the raw id
function requestedTransport(req: Request): SessionTransport {
  return req.get("X-Session-Transport")?.toLowerCase() === "bearer"
    ? "bearer"
    : "cookie";
}

//* Redis 裡存的是 user 欄位加上續期用的時間戳（epoch ms）；sessionSchema 會濾掉時間戳，
//* 所以 req.user 和 /api/currentUser 的回應不會帶出這些欄位
const sessionMetaSchema = z.object({
  createdAt: z.number(),
  renewedAt: z.number(),
  //* When Google or Facebook confirmed who is signing in; written only then. The user field
  //* `provider` can't prove it, because updates may overwrite it
  providerSignInAt: z.number().optional(),
});
type SessionMeta = z.infer<typeof sessionMetaSchema>;
type StoredSession = UserSession & SessionMeta;

async function addToUserIndex(userId: number, sessionId: string) {
  const indexKey = userSessionsKey(userId);
  await redisClient.sAdd(indexKey, sessionId);
  //* 每個成員最多活到它登入後 30 天，所以 index 在最後一次加入後 30 天也就沒用了
  await redisClient.expire(indexKey, ABSOLUTE_TIMEOUT_MS / 1000);
}

//* 把 updates 合併進一筆 Redis 裡的 session，保留續期時間戳；資料無效時丟 ZodError
function mergeSession(parsed: unknown, updates: Partial<UserSession>) {
  const filteredUpdates = Object.fromEntries(
    Object.entries(updates).filter(([, v]) => v !== undefined),
  );
  const validated = sessionSchema.parse({
    ...(parsed as object),
    ...filteredUpdates,
  });
  //* sessionSchema 會濾掉續期時間戳，要帶回去，否則 session 會被當成無效
  const meta = sessionMetaSchema.partial().parse(parsed);
  return { validated, stored: JSON.stringify({ ...validated, ...meta }) };
}

/**
 * 把 updates 寫進某個 user 在所有裝置上的 session（例如改完 DB 的 role 之後同步），
 * 到期時間不變。回傳實際更新了幾個 session。
 */
export async function updateSessionsForUser(
  userId: number,
  updates: Partial<UserSession>,
): Promise<number> {
  await ensureRedisConnection();
  const indexKey = userSessionsKey(userId);
  let updated = 0;
  for (const sessionId of await redisClient.sMembers(indexKey)) {
    try {
      const result = await updateStoredSession(
        `${REDIS_SESSION_KEY}:${sessionId}`,
        updates,
      );
      if (result === null) {
        await redisClient.sRem(indexKey, sessionId);
      } else {
        updated += 1;
      }
    } catch (error) {
      //* 一筆資料壞掉的 session 不該擋住其他 session（例如降權時其他裝置還留著舊 role）；
      //* 其他錯誤（Redis 斷線等）照樣往上丟，讓呼叫端知道沒有全部更新到
      if (!(error instanceof SyntaxError || error instanceof z.ZodError)) {
        throw error;
      }
      console.error(`Skipping invalid session for user ${userId}:`, error);
    }
  }
  return updated;
}

/**
 * Signs a user out everywhere: every session, cookie or bearer, and the sockets opened with
 * them, which are only checked when they connect.
 */
export async function revokeSessionsForUser(userId: number): Promise<void> {
  await ensureRedisConnection();
  await redisClient.del(userSessionsKey(userId));
  getSocketIO()?.in(userConnectionsRoom(userId)).disconnectSockets(true);
}

const MAX_UPDATE_ATTEMPTS = 5;

//* 讀 → 合併 → compare-and-set，到期時間不變；寫回前被別的請求改過就重讀再合併。
//* key 不存在回 null；資料無效時丟 SyntaxError / ZodError
async function updateStoredSession(
  key: string,
  updates: Partial<UserSession>,
): Promise<UserSession | null> {
  for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt += 1) {
    const raw = await redisClient.get(key);
    if (raw === null) return null;
    const { validated, stored } = mergeSession(JSON.parse(raw), updates);
    if (await compareAndSet(key, raw, stored)) return validated;
  }
  throw new UpdateSessionError("Session kept changing during update");
}

//* 只有 key 的值還是 expected 時才寫入 next；ttlSeconds 省略代表沿用原本的 TTL
async function compareAndSet(
  key: string,
  expected: string,
  next: string,
  ttlSeconds?: number,
): Promise<boolean> {
  const result = await redisClient.eval(COMPARE_AND_SET_SCRIPT, {
    keys: [key],
    arguments: [
      expected,
      next,
      ttlSeconds === undefined ? "" : String(ttlSeconds),
    ],
  });
  return result === 1;
}

// ✅ Redis 連線檢查輔助函數
async function ensureRedisConnection(): Promise<void> {
  try {
    await connectRedis();
    if (!isRedisConnected()) {
      throw new RedisConnectionError("Redis client is not connected");
    }
  } catch (error) {
    console.error("Redis connection failed:", error);
    throw new RedisConnectionError(
      error instanceof Error ? error.message : "Unknown Redis error",
    );
  }
}

/** Ends one session: its data and its place in the user's index. */
export async function deleteSession(sessionId: string): Promise<void> {
  const stored = await readSession(sessionId);
  await redisClient.del(`${REDIS_SESSION_KEY}:${sessionId}`);
  if (stored) {
    await redisClient.sRem(userSessionsKey(stored.user.userId), sessionId);
  }
}

/**
 * Opens a session for `user` and returns its id. Nobody can use it until sendSession hands the
 * id to the client, so what must be saved together with the sign-in is saved in between.
 */
export async function createUserSession(user: UserSession): Promise<string> {
  try {
    // ✅ 檢查 Redis 連線
    await ensureRedisConnection();

    const sessionId = crypto.randomBytes(512).toString("hex").normalize();
    const now = Date.now();
    const sessionData = JSON.stringify({
      ...sessionSchema.parse(user),
      createdAt: now,
      renewedAt: now,
      ...((user.provider === "google" || user.provider === "facebook") && {
        providerSignInAt: now,
      }),
    } satisfies StoredSession);

    //* Store session data in Redis with an expiration time
    await redisClient.setEx(
      `${REDIS_SESSION_KEY}:${sessionId}`,
      IDLE_TIMEOUT_SECONDS,
      sessionData,
    );
    await addToUserIndex(user.userId, sessionId);
    return sessionId;
  } catch (error) {
    console.error("Error creating user session:", error);

    // ✅ 重新拋出特定錯誤
    if (error instanceof RedisConnectionError) {
      throw error;
    }

    if (error instanceof z.ZodError) {
      throw new SessionError("Invalid user session data", "VALIDATION_ERROR");
    }

    throw new SessionError(
      "Failed to create user session",
      "CREATE_SESSION_ERROR",
    );
  }
}

/** A session that was opened and not yet handed to the client. */
export type OpenedSession = { sessionId: string; user: UserSession };

/**
 * Signs the client in. A browser gets the session as cookies and this returns null; a client
 * that sent `X-Session-Transport: bearer` gets no cookies and this returns the token, which
 * the route must put in its response body.
 */
export function sendSession(
  { sessionId, user }: OpenedSession,
  req: Request,
  res: Response,
): string | null {
  logRequest("info", "auth.succeeded", req, res, {
    userId: user.userId,
    provider: user.provider,
  });
  if (requestedTransport(req) === "bearer") return sessionId;
  setSessionCookies(res, sessionId, user.role, IDLE_TIMEOUT_SECONDS);
  return null;
}

const clearCookieOptions: CookieOptions = {
  path: "/",
  domain: COOKIE_DOMAIN,
  secure: true,
  sameSite: "lax",
};

function clearSessionCookies(res: Response) {
  res.clearCookie(COOKIE_SESSION_KEY, clearCookieOptions);
  res.clearCookie(ROLE_SESSION_KEY, clearCookieOptions);
}

export async function removeUserSession(req: Request, res: Response) {
  const session = readSessionId(req);
  const sessionId = session?.sessionId;
  //* A bearer client has no cookies, and bearer responses never carry Set-Cookie
  const clearCookies = () => {
    if (session?.transport !== "bearer") clearSessionCookies(res);
  };

  try {
    if (sessionId) {
      // ✅ 檢查 Redis 連線
      await ensureRedisConnection();
      await deleteSession(sessionId);
    }

    // ✅ 清除所有相關 Cookies
    clearCookies();
  } catch (error) {
    console.error("Error removing user session:", error);
    // 即使 Redis 刪除失敗，也至少嘗試清除 Cookies
    clearCookies();
    throw error; // 丟出錯誤讓呼叫者處理 Response
  }
}

/**
 * When a Google or Facebook sign-in opened the request's session (epoch ms); null when it was
 * opened another way or that is unknown.
 */
export async function providerSignInAt(req: Request): Promise<number | null> {
  const session = readSessionId(req);
  if (!session) return null;
  await ensureRedisConnection();
  return (await readSession(session.sessionId))?.meta.providerSignInAt ?? null;
}

//* Read-only lookup (no renewal, no cookie writes) from the cookie or the bearer header. Null
//* when Redis fails too: its callers only show more to who is signed in
export async function getUserFromRequest(
  req: Request,
): Promise<UserSession | null> {
  const session = readSessionId(req);
  if (!session) return null;
  try {
    await ensureRedisConnection();
    return (await readSession(session.sessionId))?.user ?? null;
  } catch (error) {
    console.error("Error retrieving user session:", error);
    return null;
  }
}

//* Socket.IO handshake: browsers send the session cookie, native apps `auth: { token }`.
//* Rejects when Redis fails, which says nothing about the session
export async function getUserFromHandshake(
  cookies: Record<string, string | undefined> | undefined,
  token: unknown,
): Promise<UserSession | null> {
  const session = selectSessionId(cookies?.[COOKIE_SESSION_KEY], token);
  if (!session) return null;
  await ensureRedisConnection();
  return (await readSession(session.sessionId))?.user ?? null;
}

/**
 * 給 auth middleware 用的 session 驗證：除了讀 session，也負責讓瀏覽器 cookie 跟 Redis 保持一致。
 * 瀏覽器帶著 session-id、Redis 卻沒有這個 session 時清掉 cookie，否則 Next middleware
 * 只看 cookie 會一直以為已登入（/signin 被導回首頁）。
 */
export async function authenticateRequest(
  req: Request,
  res: Response,
): Promise<UserSession | null> {
  const session = readSessionId(req);
  if (!session) {
    return null;
  }
  const { sessionId } = session;
  //* A bearer client has no cookies to keep in sync: renewal only extends the Redis TTL
  const usesCookies = session.transport === "cookie";

  const key = `${REDIS_SESSION_KEY}:${sessionId}`;
  //* Redis 連不上時往上丟 RedisConnectionError，不清 cookie：暫時故障不該把所有人登出
  await ensureRedisConnection();
  try {
    const stored = await readSession(sessionId);
    if (!stored) {
      if (usesCookies) clearSessionCookies(res);
      return null;
    }

    const { user, meta, raw } = stored;
    const now = Date.now();
    const renew = now - meta.renewedAt >= RENEW_AFTER_MS;
    const expiresAt = Math.min(
      (renew ? now : meta.renewedAt) + IDLE_TIMEOUT_SECONDS * 1000,
      meta.createdAt + ABSOLUTE_TIMEOUT_MS,
    );
    const ttlSeconds = Math.floor((expiresAt - now) / 1000);
    if (ttlSeconds <= 0) {
      await redisClient.del(key);
      if (usesCookies) clearSessionCookies(res);
      return null;
    }

    if (renew) {
      const renewed: StoredSession = { ...user, ...meta, renewedAt: now };
      //* 讀完之後若有別的請求改了這筆 session（例如 sync-role），這次就不續期，免得蓋掉新值；
      //* renewedAt 沒更新，下一個請求會再續一次
      const swapped = await compareAndSet(
        key,
        raw,
        JSON.stringify(renewed),
        ttlSeconds,
      );
      if (swapped && usesCookies) {
        setSessionCookies(res, sessionId, user.role, ttlSeconds);
      }
    } else if (usesCookies && req.cookies?.["user-role"] !== user.role) {
      //* role 改過（或 cookie 被竄改）時讓 Next middleware 看到的 role 跟 session 一致
      setRoleCookie(res, user.role, ttlSeconds);
    }
    return user;
  } catch (error) {
    throw new RedisConnectionError(
      error instanceof Error ? error.message : "Unknown Redis error",
    );
  }
}

//* Every check of who is signed in reads through here. Null when the session is gone, invalid,
//* or not in its user's index, which is how revokeSessionsForUser ends it
async function readSession(
  sessionId: string,
): Promise<{ user: UserSession; meta: SessionMeta; raw: string } | null> {
  const raw = await redisClient.get(`${REDIS_SESSION_KEY}:${sessionId}`);
  if (raw === null) return null;
  const stored = parseStoredSession(raw);
  if (!stored) {
    console.error("Invalid session data in Redis");
    return null;
  }
  const isListed = await redisClient.sIsMember(
    userSessionsKey(stored.user.userId),
    sessionId,
  );
  return isListed ? { ...stored, raw } : null;
}

function parseStoredSession(
  raw: string,
): { user: UserSession; meta: SessionMeta } | null {
  try {
    const json = JSON.parse(raw);
    const user = sessionSchema.safeParse(json);
    //* 沒有時間戳的是 2026-11-10 以前的格式，壽命 7 天，早已全部過期：一律無效
    const meta = sessionMetaSchema.safeParse(json);
    if (!user.success || !meta.success) return null;
    return { user: user.data, meta: meta.data };
  } catch {
    return null;
  }
}

export async function updateUserSession(
  req: Request,
  updates: Partial<UserSession>,
): Promise<UserSession | null> {
  try {
    const sessionId = readSessionId(req)?.sessionId;
    if (!sessionId) {
      throw new UpdateSessionError("No session ID found in the request");
    }

    // ✅ 檢查 Redis 連線
    await ensureRedisConnection();

    const validated = await updateStoredSession(
      `${REDIS_SESSION_KEY}:${sessionId}`,
      updates,
    );
    if (!validated) {
      throw new UpdateSessionError("Session not found in Redis");
    }

    return validated;
  } catch (error) {
    // ✅ 詳細的錯誤處理
    if (error instanceof RedisConnectionError) {
      console.error("Redis connection failed during session update");
      throw error;
    }

    if (error instanceof z.ZodError) {
      console.error("Session validation error:", error.issues);
      throw new UpdateSessionError("Invalid session data");
    }

    if (error instanceof UpdateSessionError) {
      throw error;
    }

    console.error("UpdateUserSession failed:", error);
    throw new UpdateSessionError(
      error instanceof Error ? error.message : "Unknown error",
    );
  }
}

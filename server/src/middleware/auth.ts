//* middleware/auth.ts
import { Request, RequestHandler, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { UserRole, UserSession } from "../schema";
import { authenticateRequest, RedisConnectionError } from "../session";
import dotenv from "dotenv";
import { HttpError } from "../utils/httpError";
import { assertMayInteract } from "../services/emailOwnership";
dotenv.config();

//* session store 連不上是暫時故障：回 503，不要讓 client 當成「沒登入」
function sessionStoreError(error: unknown) {
  if (error instanceof RedisConnectionError) {
    return new HttpError(
      503,
      "SERVICE_UNAVAILABLE",
      "Service temporarily unavailable. Please try again later.",
    );
  }
  return error;
}

// 擴展 Express Request 類型以包含 user 屬性
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: UserSession;
    }
  }
}

/**
 * 這個 request 現在的登入者；沒登入丟 401，session store 連不上丟 503。
 * route 已經用 requireAuth 時，只有要重新確認「還在登入」才需要直接呼叫。
 */
export async function requireSession(
  req: Request,
  res: Response,
): Promise<UserSession> {
  let user: UserSession | null;
  try {
    user = await authenticateRequest(req, res);
  } catch (error) {
    throw sessionStoreError(error);
  }
  if (!user) {
    throw new HttpError(401, "UNAUTHENTICATED", "Please login first");
  }
  // 驗證用戶數據的完整性
  if (!user.userId || !user.email) {
    throw new HttpError(
      401,
      "UNAUTHENTICATED",
      "Invalid session data. Please login again.",
    );
  }
  return user;
}

/**
 * 驗證用戶身份的中間件
 * 如果驗證失敗，直接返回 401 錯誤
 */
export const requireAuth: RequestHandler = asyncHandler(
  async (req, res, next) => {
    // 將用戶信息附加到 request 對象
    req.user = await requireSession(req, res);
    next();
  },
);

/**
 * 接在 requireAuth 後面：新註冊但還沒證明信箱的帳號不能貼文、留言、按讚、傳訊息、交織（ADR 0017），
 * 回 403 EMAIL_NOT_VERIFIED
 */
export const requireVerifiedEmail: RequestHandler = asyncHandler(
  async (req, res, next) => {
    await assertMayInteract(req.user!.userId);
    //* 帳號可能剛被信箱的主人接管（ADR 0016）才變成已證明；先前的使用者已被登出，不能算數
    await requireSession(req, res);
    next();
  },
);

/**
 * 可選的身份驗證中間件
 * 如果有 session 則附加用戶信息，沒有也不會阻擋請求
 */
export const optionalAuth: RequestHandler = asyncHandler(
  async (req, res, next) => {
    try {
      const user = await authenticateRequest(req, res);
      if (user) {
        req.user = user;
      }

      next();
    } catch (error) {
      console.error("Optional auth middleware error:", error);
      // 對於可選驗證，錯誤不應該阻擋請求
      next();
    }
  },
);

/**
 * 角色驗證中間件工廠函數
 * 檢查用戶是否具有指定的角色 (限定 UserRole: "user" | "admin" | "contributor")
 * 權威角色來源：始終以 Redis session 中的 req.user.role 為準，完全忽略客戶端可能偽造的 user-role cookie
 */
export function requireRole(...allowedRoles: UserRole[]): RequestHandler {
  return asyncHandler(async (req, res, next) => {
    // 若尚未經由 requireAuth 注入 req.user，嘗試從權威 session 載入
    if (!req.user) {
      try {
        const user = await authenticateRequest(req, res);
        if (user && user.userId && user.email) {
          req.user = user;
        }
      } catch (error) {
        console.error("requireRole auth check error:", error);
      }
    }

    if (!req.user) {
      return next(new HttpError(401, "UNAUTHENTICATED", "Please login first"));
    }

    // 嚴格比對來自 Redis session 的權威角色
    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new HttpError(
          403,
          "FORBIDDEN",
          `Forbidden: ${allowedRoles.join(" or ")} role required`,
        ),
      );
    }

    next();
  });
}

// 擴展 Request 接口
export interface AuthenticatedRequest extends Request {
  user?: UserSession;
}

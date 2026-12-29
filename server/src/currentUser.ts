import { asyncHandler } from "./utils/asyncHandler";
// currentUser.ts
import { Request, Response, NextFunction } from "express";
import {
  updateUserSession,
  RedisConnectionError,
  UpdateSessionError,
} from "./session";
import { requireAuth } from "./middleware/auth";
import _ from "lodash";
import Router from "express";
import { HttpError } from "./utils/httpError";
import { findEmailStatus } from "./services/emailOwnership";

const router = Router();

//* session 相關錯誤轉成可預期的 HttpError，其餘交給 errorMiddleware 當 500
function toSessionHttpError(error: unknown) {
  if (error instanceof RedisConnectionError) {
    console.error("Session store unavailable:", error);
    return new HttpError(
      503,
      "SERVICE_UNAVAILABLE",
      "Service temporarily unavailable. Please try again later.",
    );
  }
  if (error instanceof UpdateSessionError) {
    return new HttpError(401, "UNAUTHENTICATED", error.message);
  }
  return error;
}

router.get(
  "/",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    console.log("Received Request for /api/currentUser");
    try {
      if (!req.user) {
        return next(
          new HttpError(401, "UNAUTHENTICATED", "Please login first"),
        );
      }

      //* A verified email stays verified; until then the user may have opened the link since this
      //* session began, so the database answers. Its sessions need no update that could fail
      const email_status =
        req.user.email_status === "verified"
          ? "verified"
          : await findEmailStatus(req.user.userId);
      return res.status(200).json({ user: { ...req.user, email_status } });
    } catch (error) {
      return next(toSessionHttpError(error));
    }
  }),
);

router.post(
  "/update",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        return next(
          new HttpError(401, "UNAUTHENTICATED", "Please login first"),
        );
      }

      const updates = req.body.updates;

      // 安全防護：禁止一般使用者任意竄改自身權限角色或使用者 ID（防範 Privilege Escalation）
      if (updates) {
        if (updates.role && updates.role !== req.user.role) {
          return next(
            new HttpError(
              403,
              "FORBIDDEN",
              "Forbidden: Cannot change user role",
            ),
          );
        }
        if (updates.userId && Number(updates.userId) !== req.user.userId) {
          return next(
            new HttpError(403, "FORBIDDEN", "Forbidden: Cannot change user ID"),
          );
        }
      }

      if (!updates || _.isEqual(updates, req.user)) {
        return next(
          new HttpError(
            400,
            "INVALID_REQUEST",
            "No updates provided or updates are identical to current user data",
          ),
        );
      }

      const updatedUserSession = await updateUserSession(req, updates);

      if (!updatedUserSession) {
        return next(new Error("Failed to update user session"));
      }

      return res.status(200).json({ updatedUser: updatedUserSession });
    } catch (error) {
      return next(toSessionHttpError(error));
    }
  }),
);

export default router;

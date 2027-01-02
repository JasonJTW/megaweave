import { asyncHandler } from "./utils/asyncHandler";
// currentUser.ts
import { Request, Response, NextFunction } from "express";
import { requireAuth } from "./middleware/auth";
import Router from "express";
import { HttpError } from "./utils/httpError";
import { findEmailStatus } from "./services/emailOwnership";

const router = Router();

router.get(
  "/",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    console.log("Received Request for /api/currentUser");
    if (!req.user) {
      return next(new HttpError(401, "UNAUTHENTICATED", "Please login first"));
    }

    //* A verified email stays verified; until then the user may have opened the link since this
    //* session began, so the database answers. Its sessions need no update that could fail
    const email_status =
      req.user.email_status === "verified"
        ? "verified"
        : await findEmailStatus(req.user.userId);
    return res.status(200).json({ user: { ...req.user, email_status } });
  }),
);

export default router;

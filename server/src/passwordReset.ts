//* passwordReset.ts
//* A new password for someone who can't sign in, by a link sent to the account's email (ADR 0018)
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { authRateLimiter, createRateLimiter } from "./middleware/rateLimiter";
import { enqueueSendEmail } from "./queue/queues";
import { findUserIdByEmail, resetPassword } from "./services/accountService";
import { asyncHandler } from "./utils/asyncHandler";
import { HttpError } from "./utils/httpError";
import {
  EmailTokenSchema,
  RequestPasswordResetSchema,
  SetPasswordSchema,
} from "./validations";

const router = Router();

router.use(authRateLimiter);

//* Counted by address, whether or not it has an account: anyone may type someone else's
const resetMailLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  limit: 3,
  prefix: "rl:reset-password:",
  errorMessage: "Too many password reset emails, please try again later.",
  keyGenerator: (req) => `email:${req.body.email.toLowerCase()}`,
});

// POST /api/password-reset — emails the link. Answers the same without an account
router.post(
  "/",
  (req: Request, _res: Response, next: NextFunction) => {
    req.body = RequestPasswordResetSchema.parse(req.body);
    next();
  },
  resetMailLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = await findUserIdByEmail(req.body.email);
    if (userId !== undefined) {
      await enqueueSendEmail({
        template: "reset-password",
        recipientId: userId,
      });
    }
    return res
      .status(202)
      .json({ message: "A link was sent if the email has an account" });
  }),
);

// PUT /api/password-reset — the page the link opens sends its token and the new password
router.put(
  "/",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const link = EmailTokenSchema.safeParse(req.body);
    if (!link.success) {
      return next(
        new HttpError(400, "RESET_LINK_INVALID", "The link is incomplete"),
      );
    }
    const { password } = SetPasswordSchema.parse(req.body);
    await resetPassword(link.data.token, password);
    return res.status(200).json({ message: "Password saved" });
  }),
);

export default router;

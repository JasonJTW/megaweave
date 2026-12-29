import { asyncHandler } from "./utils/asyncHandler";
//* signin.ts

import { NextFunction, Request, Response, Router } from "express";
import { SigninUserSchema } from "./validations";
import { sendSession } from "./session";
import { OAuth2Client } from "google-auth-library";
import dotenv from "dotenv";
import { authRateLimiter, createRateLimiter } from "./middleware/rateLimiter";
import { HttpError } from "./utils/httpError";
import { logRequest, requestIdOf } from "./utils/requestLog";
import { signInNative, signInWithProvider } from "./services/accountService";
import {
  verifyFacebookLimitedToken,
  verifyFacebookToken,
} from "./services/facebookAuth";
import { z } from "zod";
dotenv.config();
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const router = Router();

//* What went wrong before a request could be made: Google's window did not open, for example.
//* A fixed list, because anyone can send this and it ends up in the log
const problemSchema = z.object({
  problem: z.enum(["in_app_browser", "google_button_missing", "google_error"]),
});

//* Its own limit, and so before the sign-in limiter below: whoever clicks a broken button a few
//* times must still be able to sign in another way
const problemLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  limit: 5,
  prefix: "rl:signin-problem:",
  errorMessage: "Too many reports, please try again later.",
});

router.post(
  "/problem",
  problemLimiter,
  (req: Request, res: Response, next: NextFunction) => {
    const report = problemSchema.safeParse(req.body);
    if (!report.success) {
      return next(new HttpError(400, "INVALID_REQUEST", "Unknown problem"));
    }
    logRequest("warn", "signin.problem", req, res, report.data);
    return res.status(202).json({ requestId: requestIdOf(res) });
  },
);

// Apply tiered strict rate limiting to all auth signin routes
router.use(authRateLimiter);

/// env check
if (!GOOGLE_CLIENT_ID) {
  throw new Error("Missing required environment variable: GOOGLE_CLIENT_ID");
}

// Native sign in
router.post(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const { email, password } = SigninUserSchema.parse(req.body);

    //* token is null for the web client (it got cookies) and omitted from the response
    const token = sendSession(await signInNative(email, password), req, res);
    res
      .status(200)
      .json({ message: "Signin successful", ...(token && { token }) });
  }),
);

//* Google sign in

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

//* Why google-auth-library refused a token. Its messages quote the token or its payload, so only
//* these fixed beginnings of them are ever logged
const GOOGLE_REJECTIONS = [
  "Token used too late",
  "Token used too early",
  "Wrong recipient",
  "Invalid token signature",
  "Invalid issuer",
  "Wrong number of segments",
  "No pem found",
  "Failed to retrieve verification certificates",
];

function googleRejection(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return (
    GOOGLE_REJECTIONS.find((known) => message.startsWith(known)) ??
    "Google token not accepted"
  );
}

async function verifyGoogleCredential(credential: string) {
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID,
    });
    return ticket.getPayload();
  } catch (error) {
    //* An invalid or expired credential is expected, so 401 as for Facebook
    throw new HttpError(
      401,
      "INVALID_SOCIAL_TOKEN",
      "Invalid Google credential",
      undefined,
      googleRejection(error),
    );
  }
}

router.post(
  "/google",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const { credential } = req.body;

    if (!credential) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Credential is required"),
      );
    }

    const googleUser = await verifyGoogleCredential(credential);

    if (!googleUser || !googleUser.email) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid Google user"));
    }

    // 檢查必要的 Google 用戶資料
    if (!googleUser.sub) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Invalid Google user ID"),
      );
    }

    //* An unverified address proves nothing about who owns it, and the email links to an
    //* existing account
    if (googleUser.email_verified !== true) {
      return next(
        new HttpError(
          401,
          "INVALID_SOCIAL_TOKEN",
          "The Google account's email is not verified",
        ),
      );
    }

    const { session, tookOver } = await signInWithProvider({
      provider: "google",
      id: googleUser.sub,
      email: googleUser.email,
      name: googleUser.name,
    });
    const token = sendSession(session, req, res);
    return res.status(200).json({
      message: "Google sign in successful",
      ...(token && { token }),
      ...(tookOver && { passwordRemoved: true }),
    });
  }),
);

// Facebook sign in
//* The web SDK and a classic iOS login send a Graph `accessToken`; an iOS Limited Login
// sends its OIDC `authenticationToken`. Exactly one of them, as in the OpenAPI `oneOf`.
const facebookSigninSchema = z.union([
  z.object({
    accessToken: z.string().min(1),
    authenticationToken: z.never().optional(),
  }),
  z.object({
    authenticationToken: z.string().min(1),
    accessToken: z.never().optional(),
  }),
]);

router.post(
  "/facebook",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const payload = facebookSigninSchema.safeParse(req.body);

    if (!payload.success) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Access token is required"),
      );
    }

    const verification =
      payload.data.accessToken !== undefined
        ? await verifyFacebookToken(payload.data.accessToken)
        : await verifyFacebookLimitedToken(payload.data.authenticationToken);
    if (!verification.ok && verification.reason === "unavailable") {
      return next(
        new HttpError(
          503,
          "SERVICE_UNAVAILABLE",
          "Facebook sign in is unavailable",
        ),
      );
    }

    if (!verification.ok || !verification.user.email) {
      return next(
        new HttpError(
          401,
          "INVALID_SOCIAL_TOKEN",
          "Invalid Facebook token or email not provided",
        ),
      );
    }

    const { session, tookOver } = await signInWithProvider({
      provider: "facebook",
      id: verification.user.id,
      email: verification.user.email,
      name: verification.user.name,
    });
    const token = sendSession(session, req, res);
    return res.status(200).json({
      message: "Facebook sign in successful",
      ...(token && { token }),
      ...(tookOver && { passwordRemoved: true }),
    });
  }),
);

export default router;

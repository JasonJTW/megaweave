import { asyncHandler } from "./utils/asyncHandler";
// server/src/me.ts
// GET /api/me — aggregates all data needed by the client UserPage in one request.
// Replaces: /api/userprofile/bio, /custom_name, /contact_email, /contact_phone,
//           /api/user/stats, /api/posts/user, /api/weaves

import Router, { NextFunction, Request, Response } from "express";
import { RowDataPacket } from "mysql2";
import dbPool from "./utils/db";
import { POST_COLUMNS_SQL } from "./services/postService";
import { requireAuth, requireSession } from "./middleware/auth";
import {
  WEAVE_QUERY_BASE,
  type WeaveOutput,
  processWeaveRows,
} from "./services/weave";
import {
  EmailTokenSchema,
  SetPasswordSchema,
  ShownAccountSchema,
  UpdateLocaleSchema,
} from "./validations";
import { authRateLimiter, createRateLimiter } from "./middleware/rateLimiter";
import {
  needsEmailVerification,
  setPassword,
  verifyEmail,
} from "./services/accountService";
import { enqueueSendEmail } from "./queue/queues";
import { providerSignInAt } from "./session";
import { HttpError } from "./utils/httpError";

const router = Router();

// ─── GET /api/me ──────────────────────────────────────────────────────────────

router.get(
  "/",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.userId;
    const userRole = req.user!.role;

    // Run all independent queries in parallel
    const [profileRows, statsRows, postsRows, weaveRows, memberRows] =
      await Promise.all([
        // 1. user_profiles — bio, custom_name, contact_email, contact_phone
        dbPool.execute<RowDataPacket[]>(
          `SELECT bio, custom_name, contact_email, contact_phone
         FROM user_profiles
         WHERE user_id = ?`,
          [userId],
        ),

        // 2. user_stats
        dbPool.execute<RowDataPacket[]>(
          `SELECT post_count, weave_count, points, give_success_rate,
                total_likes, total_views, last_calculated_at
         FROM user_stats
         WHERE user_id = ?`,
          [userId],
        ),

        // 3. user's posts (with images)
        dbPool.execute<RowDataPacket[]>(
          `SELECT ${POST_COLUMNS_SQL}, GROUP_CONCAT(i.s3_key ORDER BY i.id ASC) AS s3_keys
         FROM posts p
         LEFT JOIN images i ON p.id = i.post_id
         WHERE p.user_id = ? AND p.deleted_at IS NULL
         GROUP BY p.id
         ORDER BY p.created_at DESC`,
          [userId],
        ),

        // 4. weaves (giver or receiver)
        //* 共用 WEAVE_QUERY_BASE：手抄的 SELECT 少了流向單位與發文者欄位
        dbPool.execute<WeaveOutput[]>(
          `${WEAVE_QUERY_BASE}
         WHERE (w.giver_id = ? OR w.receiver_id = ?)
         GROUP BY w.id
         ORDER BY w.created_at DESC`,
          [userId, userId],
        ),

        // 5. member profile — only queried for contributor/admin, returns [] otherwise
        userRole === "contributor" || userRole === "admin"
          ? dbPool.query<RowDataPacket[]>(
              `SELECT * FROM members WHERE user_id = ?`,
              [userId],
            )
          : Promise.resolve([[]] as unknown as [RowDataPacket[], unknown]),
      ]);

    const profile = (profileRows[0] as RowDataPacket[])[0] ?? {};
    const stats = (statsRows[0] as RowDataPacket[])[0] ?? null;
    const posts = postsRows[0] as RowDataPacket[];
    //* 領取組織物品的人看到的 Giver 是組織名義（#140、ADR 0004）
    const weaves = await processWeaveRows(weaveRows[0] as WeaveOutput[], {
      viewerUserId: userId,
    });
    const member = (memberRows[0] as RowDataPacket[])[0] ?? null;

    return res.status(200).json({
      profile: {
        bio: profile.bio ?? "",
        custom_name:
          (profile.custom_name && profile.custom_name.trim()) ||
          req.user!.username,
        contact_email: profile.contact_email ?? null,
        contact_phone: profile.contact_phone ?? null,
      },
      stats: {
        postCount: stats?.post_count ?? 0,
        weaveCount: stats?.weave_count ?? 0,
        points: stats?.points != null ? Number(stats.points) : 0,
        giveSuccessRate:
          stats?.give_success_rate != null
            ? Number(stats.give_success_rate)
            : 0,
        totalLikes: stats?.total_likes ?? 0,
        totalViews: stats?.total_views ?? 0,
        lastCalculatedAt: stats?.last_calculated_at ?? null,
      },
      posts,
      weaves,
      // null when user is not contributor/admin
      member: member ?? null,
    });
  }),
);

// ─── PUT /api/me/locale ───────────────────────────────────────────────────────
// Called only by the client's language switcher, so visiting /en never changes it.

router.put(
  "/locale",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const { locale } = UpdateLocaleSchema.parse(req.body);
    await dbPool.execute("UPDATE users SET locale = ? WHERE id = ?", [
      locale,
      req.user!.userId,
    ]);
    return res.status(200).json({ locale });
  }),
);

// ─── PUT /api/me/password ─────────────────────────────────────────────────────
// There is no email verification and no "forgot password", so the proof that the owner is
// asking is a Google or Facebook sign-in moments ago. An older session is not enough: whoever
// holds a device that was left signed in could otherwise lock the owner in with a password.

const PROVIDER_SIGNIN_WINDOW_MS = 10 * 60 * 1000;

router.put(
  "/password",
  authRateLimiter,
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const shown = ShownAccountSchema.safeParse(req.body);
    if (!shown.success) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "public_id is required"),
      );
    }
    const { password } = SetPasswordSchema.parse(req.body);
    const lastSignIn = await providerSignInAt(req);
    if (
      lastSignIn === null ||
      Date.now() - lastSignIn > PROVIDER_SIGNIN_WINDOW_MS
    ) {
      return next(
        new HttpError(
          403,
          "PROVIDER_SIGNIN_REQUIRED",
          "Sign in with Google or Facebook again to set a password",
        ),
      );
    }
    await setPassword(req.user!.userId, shown.data.public_id, password);
    return res.status(200).json({ message: "Password saved" });
  }),
);

// ─── Email verification (ADR 0017) ────────────────────────────────────────────

//* Counted by account, so it must come after requireAuth
const verificationMailLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  limit: 3,
  prefix: "rl:verify-email:",
  errorMessage: "Too many verification emails, please try again later.",
  keyGenerator: (req) => `user:${req.user!.userId}`,
});

// POST /api/me/email-verification — sends the link again; nothing when it isn't needed
router.post(
  "/email-verification",
  requireAuth,
  verificationMailLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const { userId } = req.user!;
    if (await needsEmailVerification(userId)) {
      await enqueueSendEmail({ template: "verify-email", recipientId: userId });
    }
    return res.status(202).json({ message: "Verification email requested" });
  }),
);

// PUT /api/me/email-verification — the page the link opens sends its token here
router.put(
  "/email-verification",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const parsed = EmailTokenSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(
        new HttpError(400, "EMAIL_LINK_INVALID", "The link is incomplete"),
      );
    }
    await verifyEmail(req.user!.userId, parsed.data.token, () =>
      requireSession(req, res),
    );
    return res.status(200).json({ message: "Email verified" });
  }),
);

export default router;

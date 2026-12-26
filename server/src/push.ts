// /api/push: Push Devices and Push Categories (GLOSSARY) of the logged-in user, the
// key browsers subscribe with, and the app icon badge count.
// Delivery itself runs in the push-delivery job (services/push).
import Router, { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "./utils/asyncHandler";
import { requireAuth } from "./middleware/auth";
import { getUserFromRequest } from "./session";
import { withAccountLocked } from "./services/accountService";
import { HttpError } from "./utils/httpError";
import { createRateLimiter } from "./middleware/rateLimiter";
import { enqueuePushDelivery } from "./queue/queues";
import {
  appBadgeCount,
  ownsPushDevice,
  pushPreferences,
  PushPreferencesChangeSchema,
  pushPublicKey,
  PushSubscriptionSchema,
  registerPushDevice,
  removePushDevice,
  updatePushPreferences,
} from "./services/push";

const router = Router();

const DeviceSchema = z.object({ endpoint: z.string().min(1).max(1024) });

// A test Push reaches a push service on the user's behalf: a few a minute per account.
// Counted by account, so it must come after requireAuth.
const testPushLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  limit: 3,
  prefix: "rl:push-test:",
  errorMessage: "Too many test Pushes, please try again in a minute.",
  keyGenerator: (req) => `user:${req.user!.userId}`,
});

// GET /public-key — null when Push is not configured on this server
router.get("/public-key", (_req: Request, res: Response) => {
  res.status(200).json({ publicKey: pushPublicKey() });
});

// PUT /devices — store this device (the browser's PushSubscription) for the logged-in user;
// a device another account used is re-bound to this one
router.put(
  "/devices",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    if (!pushPublicKey()) {
      return next(
        new HttpError(503, "SERVICE_UNAVAILABLE", "Push is not configured"),
      );
    }
    const parsed = PushSubscriptionSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Invalid push subscription"),
      );
    }
    const { userId } = req.user!;
    await withAccountLocked(userId, async (connection) => {
      //* The device outlives the session, so the session has to be valid still
      if (!(await getUserFromRequest(req))) {
        throw new HttpError(401, "UNAUTHENTICATED", "Please login first");
      }
      await registerPushDevice(
        userId,
        parsed.data,
        req.get("user-agent") ?? null,
        connection,
      );
    });
    res.status(200).json({ success: true });
  }),
);

// DELETE /devices — remove this device; called when Push is turned off and before logout
router.delete(
  "/devices",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const parsed = DeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid endpoint"));
    }
    await removePushDevice(req.user!.userId, parsed.data.endpoint);
    res.status(200).json({ success: true });
  }),
);

// POST /devices/test — send a test Push to this device (one of the user's Push Devices)
// through the push-delivery job; no Notification, Push Categories don't apply
router.post(
  "/devices/test",
  requireAuth,
  testPushLimiter,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    if (!pushPublicKey()) {
      return next(
        new HttpError(503, "SERVICE_UNAVAILABLE", "Push is not configured"),
      );
    }
    const parsed = DeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid endpoint"));
    }
    const userId = req.user!.userId;
    const { endpoint } = parsed.data;
    if (!(await ownsPushDevice(userId, endpoint))) {
      return next(
        new HttpError(
          404,
          "PUSH_DEVICE_NOT_FOUND",
          "This device is not one of your Push Devices",
        ),
      );
    }
    await enqueuePushDelivery({ kind: "test", userId, endpoint });
    res.status(200).json({ success: true });
  }),
);

// GET /badge — the app icon badge count (unread Notifications plus unread conversations),
// the same number every Push carries; the open app shows it after each read
router.get(
  "/badge",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    res.status(200).json({ badge: await appBadgeCount(req.user!.userId) });
  }),
);

// GET /preferences — the account's Push Categories (defaults when it never changed any)
router.get(
  "/preferences",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    res.status(200).json(await pushPreferences(req.user!.userId));
  }),
);

// PATCH /preferences — turn some Push Categories on or off; returns all of them
router.patch(
  "/preferences",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const parsed = PushPreferencesChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Invalid push preferences"),
      );
    }
    res
      .status(200)
      .json(await updatePushPreferences(req.user!.userId, parsed.data));
  }),
);

export default router;

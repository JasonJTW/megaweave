// /api/push: Push Devices and Push Categories (GLOSSARY) of the logged-in user, and the
// key browsers subscribe with.
// Delivery itself runs in the push-delivery job (services/push).
import Router, { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "./utils/asyncHandler";
import { requireAuth } from "./middleware/auth";
import { HttpError } from "./utils/httpError";
import {
  pushPreferences,
  PushPreferencesChangeSchema,
  pushPublicKey,
  PushSubscriptionSchema,
  registerPushDevice,
  removePushDevice,
  updatePushPreferences,
} from "./services/push";

const router = Router();

const RemoveDeviceSchema = z.object({ endpoint: z.string().min(1).max(1024) });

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
    await registerPushDevice(
      req.user!.userId,
      parsed.data,
      req.get("user-agent") ?? null,
    );
    res.status(200).json({ success: true });
  }),
);

// DELETE /devices — remove this device; called when Push is turned off and before logout
router.delete(
  "/devices",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const parsed = RemoveDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid endpoint"));
    }
    await removePushDevice(req.user!.userId, parsed.data.endpoint);
    res.status(200).json({ success: true });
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

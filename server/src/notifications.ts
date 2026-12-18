import { asyncHandler } from "./utils/asyncHandler";
import Router, { NextFunction, Request, Response } from "express";
import dbPool from "./utils/db";
import { requireAuth } from "./middleware/auth";
import { RowDataPacket } from "mysql2";
import { HttpError } from "./utils/httpError";
import { PaginationQuerySchema } from "./utils/paginationSchema";

const router = Router();

// GET / - Get user's notifications
router.get(
  "/",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const userId = req.user!.userId;
    const pagination = PaginationQuerySchema.safeParse(req.query);
    if (!pagination.success) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid pagination"));
    }
    const { page, limit = 20 } = pagination.data;
    const offset = (page - 1) * limit;

    const [notifications] = await dbPool.execute<RowDataPacket[]>(
      `SELECT n.*,
              COALESCE(NULLIF(TRIM(up.custom_name), ''), s.username) as sender_name,
              s.avatar_url as sender_avatar
       FROM notifications n
       LEFT JOIN users s ON n.sender_id = s.id
       LEFT JOIN user_profiles up ON s.id = up.user_id
       WHERE n.recipient_id = ?
       ORDER BY n.created_at DESC
       LIMIT ? OFFSET ?`,
      [userId, limit.toString(), offset.toString()],
    );

    // Get unread count
    const [countResult] = await dbPool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) as unread_count
       FROM notifications
       WHERE recipient_id = ? AND is_read = 0`,
      [userId],
    );

    res.status(200).json({
      notifications,
      unreadCount: countResult[0].unread_count,
    });
  }),
);

// PATCH /:id/read - Mark single notification as read
router.patch(
  "/:id/read",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.userId;
    const notificationId = req.params.id;

    await dbPool.execute(
      `UPDATE notifications
       SET is_read = 1
       WHERE id = ? AND recipient_id = ?`,
      [notificationId, userId],
    );

    res.status(200).json({ success: true });
  }),
);

// PUT /read-all - Mark all as read
router.put(
  "/read-all",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.userId;

    await dbPool.execute(
      `UPDATE notifications
       SET is_read = 1
       WHERE recipient_id = ?`,
      [userId],
    );

    res.status(200).json({ success: true });
  }),
);

export default router;

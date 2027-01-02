import { asyncHandler } from "./utils/asyncHandler";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { memoryUpload, updateAvatar } from "./upload";
import { defaultImageStorage } from "./storage/ImageStorage";
import { Response, Router, NextFunction } from "express";
import { requireAuth, AuthenticatedRequest } from "./middleware/auth";
import { randomUUID } from "crypto";
import dotenv from "dotenv";
import dbPool from "./utils/db";
import { updateSessionsForUser } from "./session";
import { HttpError } from "./utils/httpError";
dotenv.config();

const S3_BUCKET_AVATAR_FOLDER =
  process.env.S3_BUCKET_AVATAR_FOLDER || "avatars";

/**
 * Copies the saved avatar into the user's sessions, on every device. Call it after the change
 * is committed, and last: it may fail, and a retry no longer knows which old image to delete.
 */
async function syncSessionAvatar(connection: PoolConnection, userId: number) {
  await connection.beginTransaction();
  //* Locked until the sessions are written, so of two changes at once the later one ends up there
  const [[saved]] = await connection.execute<RowDataPacket[]>(
    "SELECT avatar_url, avatar_key FROM users WHERE id = ? FOR UPDATE",
    [userId],
  );
  await updateSessionsForUser(userId, {
    avatar_url: saved.avatar_url,
    avatar_key: saved.avatar_key,
  });
  await connection.commit();
}

const router = Router();
router.post(
  "/",
  requireAuth,
  memoryUpload.single("avatar"),
  asyncHandler(
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      let connection;
      try {
        // * start transaction
        if (!req.file) {
          return next(
            new HttpError(
              400,
              "IMAGE_REQUIRED",
              "Please upload an image file.",
            ),
          );
        }

        const userId = req.user!.userId;
        const userRole = req.user!.role;

        // Upload directly to S3 (Lambda resizer handles thumbnailing asynchronously)
        const { key: avatarKey, url: avatarUrl } =
          await defaultImageStorage.upload(
            req.file.buffer,
            S3_BUCKET_AVATAR_FOLDER,
            `${Date.now()}-${randomUUID()}.webp`,
          );

        connection = await dbPool.getConnection();
        await connection.beginTransaction();

        const result = await updateAvatar(
          connection,
          userId,
          userRole,
          avatarUrl,
          avatarKey,
        );
        await connection.commit();

        //! async delete old avatar (file-and-forget)
        const oldAvatarKey = result.oldAvatarKey;
        const newAvatarKey = avatarKey;
        if (oldAvatarKey && oldAvatarKey !== newAvatarKey) {
          void defaultImageStorage
            .delete([oldAvatarKey])
            .then(() => console.log(`Delete old Avatar ${oldAvatarKey}`))
            .catch((e) =>
              console.error("Failed to delete old avatar (async):", e),
            );
        }
        await syncSessionAvatar(connection, userId);
        return res.status(200).json({
          message: "Avatar uploaded successfully.",
          avatarUrl: result.avatarUrl,
          avatarKey: result.avatarKey,
        });
      } catch (error) {
        if (connection) {
          try {
            await connection.rollback();
          } catch (rollbackError) {
            console.error("Error rolling back transaction:", rollbackError);
          }
        }
        return next(error);
      } finally {
        if (connection) {
          connection.release();
        }
      }
    },
  ),
);

router.delete(
  "/",
  requireAuth,
  asyncHandler(
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      let connection;
      try {
        const userId = req.user!.userId;

        connection = await dbPool.getConnection();
        await connection.beginTransaction();

        // Get current avatar key before deleting
        let oldAvatarKey: string | null = null;

        const [rows] = await connection.execute<RowDataPacket[]>(
          `SELECT avatar_key FROM users WHERE id = ?`,
          [userId],
        );

        if (Array.isArray(rows) && rows.length > 0) {
          oldAvatarKey = (rows[0] as RowDataPacket).avatar_key;
        }

        // Update database to remove avatar
        await connection.execute(
          `UPDATE users SET avatar_url = NULL, avatar_key = NULL WHERE id = ?`,
          [userId],
        );

        await connection.commit();
        //! async delete avatar from S3 (fire-and-forget)
        // todo:
        if (oldAvatarKey) {
          void defaultImageStorage
            .delete([oldAvatarKey])
            .then(() => console.log(`Deleted avatar ${oldAvatarKey}`))
            .catch((e) =>
              console.error("Failed to delete avatar from S3 (async):", e),
            );
        }

        await syncSessionAvatar(connection, userId);
        return res.status(200).json({
          message: "Avatar removed successfully.",
        });
      } catch (error) {
        if (connection) {
          try {
            await connection.rollback();
          } catch (rollbackError) {
            console.error("Error rolling back transaction:", rollbackError);
          }
        }
        return next(error);
      } finally {
        if (connection) {
          connection.release();
        }
      }
    },
  ),
);

export default router;

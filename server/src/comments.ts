// routes/comments.ts
import express, { Request, Response, NextFunction } from "express";
import { RowDataPacket, ResultSetHeader } from "mysql2";
import { PoolConnection } from "mysql2/promise";
import dbPool from "./utils/db";
import { createNotification } from "./utils/notificationService";
import { enqueueUserVectorUpdate } from "./queue/queues";
import { requireAuth } from "./middleware/auth";
import { HttpError } from "./utils/httpError";
import { PostIdSchema } from "./utils/idSchemas";
import { getUserFromCookie } from "./session";
import { isPostVisibleTo, viewerVisibility } from "./services/postVisibility";
import { maskOrgComments, orgSideNameFor } from "./services/orgPublisher";

const router = express.Router();

interface CommentRow extends RowDataPacket {
  id: number;
  post_id: number;
  item_id: number | null;
  parent_id: number | null;
  user_id: number;
  content: string;
  root_id: number | null;
  depth: number;
  path: string;
  created_at: Date;
  username?: string;
  avatar_url?: string;
  public_id?: string;
  like_count?: number;
  reply_count?: number;
}

interface CommentWithChildren extends CommentRow {
  children: CommentWithChildren[];
}

/**
 * POST /comments
 * 創建新留言
 */
router.post(
  "/",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    const sessionUserId = req.user!.userId;
    const {
      post_id: rawPostId,
      item_id = null,
      parent_id = null,
      user_id,
      content,
    } = req.body;

    // 驗證資源所有權：防止冒用他人 ID 發表留言
    if (
      user_id !== undefined &&
      user_id !== null &&
      Number(user_id) !== sessionUserId
    ) {
      return next(
        new HttpError(
          403,
          "FORBIDDEN",
          "Forbidden: You cannot post comments on behalf of another user",
        ),
      );
    }

    const effectiveUserId = sessionUserId;

    const parsedPostId = PostIdSchema.safeParse(rawPostId);
    if (!parsedPostId.success) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid post id"));
    }
    const post_id = parsedPostId.data;

    if (!content?.trim()) {
      return next(
        new HttpError(400, "COMMENT_EMPTY", "Comment content cannot be empty"),
      );
    }

    let connection: PoolConnection;
    try {
      connection = await dbPool.getConnection();
    } catch (err) {
      return next(err);
    }

    try {
      await connection.beginTransaction();

      // 看不到的組織貼文與不存在一樣（ADR 0003）：不能留言，也不會通知
      if (!(await isPostVisibleTo(connection, post_id, effectiveUserId))) {
        await connection.rollback();
        return next(new HttpError(404, "POST_NOT_FOUND", "Post not found"));
      }

      // 如果指定了 item_id，驗證該 item 屬於這個 post
      if (item_id) {
        const [itemRows] = await connection.execute<RowDataPacket[]>(
          "SELECT id FROM items WHERE id = ? AND post_id = ?",
          [item_id, post_id],
        );
        if (itemRows.length === 0) {
          await connection.rollback();
          return next(
            new HttpError(
              400,
              "INVALID_REQUEST",
              "Item not found in this post",
            ),
          );
        }
      }

      let rootId: number | null = null;
      let depth = 0;
      let path = "";
      let effectiveItemId = item_id;

      if (parent_id) {
        // 取得父留言資料
        const [parentRows] = await connection.execute<CommentRow[]>(
          `SELECT id, root_id, depth, path, item_id, post_id 
         FROM comments 
         WHERE id = ? AND is_deleted = 0`,
          [parent_id],
        );

        if (parentRows.length === 0) {
          await connection.rollback();
          return next(
            new HttpError(404, "COMMENT_NOT_FOUND", "Parent comment not found"),
          );
        }

        const parent = parentRows[0];

        // 驗證父留言屬於同一篇 post
        if (parent.post_id !== post_id) {
          await connection.rollback();
          return next(
            new HttpError(
              400,
              "INVALID_REQUEST",
              "Parent comment not in this post",
            ),
          );
        }

        // 子留言繼承父留言的 item_id
        effectiveItemId = parent.item_id;

        // 深度限制
        if (parent.depth >= 10) {
          await connection.rollback();
          return next(
            new HttpError(
              400,
              "REPLY_DEPTH_EXCEEDED",
              "Maximum reply depth exceeded",
            ),
          );
        }

        rootId = parent.root_id;
        depth = parent.depth + 1;
        path = parent.path ? `${parent.path}/${parent.id}` : `/${parent.id}`;

        // 更新父留言的 reply_count
        await connection.execute(
          "UPDATE comments SET reply_count = reply_count + 1 WHERE id = ?",
          [parent_id],
        );
      }

      // 插入新留言
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO comments 
       (post_id, item_id, parent_id, user_id, content, root_id, depth, path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          post_id,
          effectiveItemId,
          parent_id,
          effectiveUserId,
          content.trim(),
          rootId,
          depth,
          path,
        ],
      );

      const insertedId = result.insertId;

      // 頂層留言：更新 root_id 為自己
      if (!parent_id) {
        await connection.execute(
          "UPDATE comments SET root_id = ? WHERE id = ?",
          [insertedId, insertedId],
        );
      }

      await connection.commit();

      const [newCommentRows] = await connection.execute<CommentRow[]>(
        `SELECT 
        c.*,
        COALESCE(NULLIF(TRIM(up.custom_name), ''), u.username) AS username,
        u.avatar_url,
        u.public_id
      FROM comments c
      LEFT JOIN users u ON c.user_id = u.id
      LEFT JOIN user_profiles up ON c.user_id = up.user_id
      WHERE c.id = ?`,
        [insertedId],
      );

      const newComment = newCommentRows[0];

      // Notification Logic
      try {
        // 1. Fetch Post details (Owner & Title)
        const [postRows] = await connection.execute<RowDataPacket[]>(
          "SELECT user_id, title, public_id FROM posts WHERE id = ?",
          [post_id],
        );

        if (postRows.length > 0) {
          const post = postRows[0];

          // Notify Post Owner if commenter is not the owner
          if (post.user_id !== effectiveUserId) {
            const io = req.app.get("io"); // Get io from app
            if (io) {
              // Get commenter name
              const commenterName = newComment.username || "Someone";

              await createNotification(io, {
                recipient_id: post.user_id,
                sender_id: effectiveUserId,
                type: "COMMENT",
                title: "New Comment",
                content: `${commenterName} commented on your post "${post.title}"`,
                params: { actorName: commenterName, postTitle: post.title },
                link: `/item/${post.public_id}#comment-${newComment.id}`,
              });
            }

            // 🧠 非作者留言 → 觸發使用者興趣向量更新（fire-and-forget）
            enqueueUserVectorUpdate({
              userId: effectiveUserId,
              postId: post_id,
              action: "comment",
            }).catch((err) =>
              console.error("Failed to enqueue user-vector (comment):", err),
            );
          }

          // Optional: Notify parent comment author if reply
          if (parent_id) {
            const [parentComment] = await connection.execute<RowDataPacket[]>(
              "SELECT user_id FROM comments WHERE id = ?",
              [parent_id],
            );

            if (
              parentComment.length > 0 &&
              parentComment[0].user_id !== effectiveUserId &&
              parentComment[0].user_id !== post.user_id
            ) {
              const io = req.app.get("io");
              if (io) {
                //* 經手窗口回覆組織物品下的留言：不是該組織成員的人收到的是組織名義、沒有個人寄件人（#140）
                const orgName =
                  post.user_id === effectiveUserId
                    ? await orgSideNameFor(
                        connection,
                        post_id,
                        parentComment[0].user_id,
                      )
                    : null;
                const commenterName =
                  orgName ?? (newComment.username || "Someone");
                await createNotification(io, {
                  recipient_id: parentComment[0].user_id,
                  sender_id: orgName ? null : effectiveUserId,
                  type: "COMMENT_REPLY",
                  title: "New Reply",
                  content: `${commenterName} replied to your comment`,
                  params: { actorName: commenterName },
                  link: `/item/${post.public_id}#comment-${newComment.id}`,
                });
              }
            }
          }
        }
      } catch (notifError) {
        console.error("Failed to send comment notification:", notifError);
        // Don't fail the request if notification fails
      }

      res.status(201).json({
        message: "Comment created",
        comment: newComment,
      });
    } catch (err) {
      //* rollback 失敗也要把原本的錯誤交給 errorMiddleware
      await connection
        .rollback()
        .catch((e) => console.error("Rollback failed:", e));
      return next(err);
    } finally {
      connection.release();
    }
  },
);

/**
 * GET /comments?post_id=123
 * GET /comments?post_id=123&item_id=1
 * GET /comments?post_id=123&item_id=all
 *
 * 🔥 修改：JOIN users 表獲取 public_id
 */
router.get("/", async (req: Request, res: Response, next: NextFunction) => {
  const postId = Number(req.query.post_id);
  const itemIdParam = req.query.item_id;

  if (!postId || isNaN(postId)) {
    return next(
      new HttpError(400, "INVALID_REQUEST", "Valid post_id is required"),
    );
  }

  try {
    const session = await getUserFromCookie(req);
    if (!(await isPostVisibleTo(dbPool, postId, session?.userId))) {
      return next(new HttpError(404, "POST_NOT_FOUND", "Post not found"));
    }

    let query = `
      SELECT 
        c.*,
        COALESCE(NULLIF(TRIM(up.custom_name), ''), u.username) AS username,
        u.avatar_url,
        u.public_id
      FROM comments c
      LEFT JOIN users u ON c.user_id = u.id
      LEFT JOIN user_profiles up ON c.user_id = up.user_id
      WHERE c.post_id = ? AND c.is_deleted = 0
    `;
    const params: (number | string)[] = [postId];

    // 篩選特定 item 或 all
    if (itemIdParam === "all") {
      query += " AND c.item_id IS NULL";
    } else if (itemIdParam && !isNaN(Number(itemIdParam))) {
      query += " AND c.item_id = ?";
      params.push(Number(itemIdParam));
    }

    query += `
      ORDER BY 
        c.item_id IS NULL DESC,
        c.item_id ASC,
        COALESCE(c.root_id, c.id) ASC,
        c.depth ASC,
        c.created_at ASC
    `;

    const [rows] = await dbPool.execute<CommentRow[]>(query, params);
    //* 經手窗口在組織物品下的留言以組織名義顯示（#140、ADR 0004）
    await maskOrgComments(dbPool, postId, rows, {
      viewerUserId: session?.userId,
    });

    // 建立樹狀結構
    const commentMap = new Map<number, CommentWithChildren>();
    rows.forEach((c) => commentMap.set(c.id, { ...c, children: [] }));

    const roots: CommentWithChildren[] = [];
    rows.forEach((comment) => {
      const node = commentMap.get(comment.id)!;
      if (!comment.parent_id) {
        roots.push(node);
      } else {
        const parent = commentMap.get(comment.parent_id);
        if (parent) parent.children.push(node);
      }
    });

    // 依 item 分組
    const grouped: Record<string, CommentWithChildren[]> = { all: [] };

    roots.forEach((comment) => {
      const key = comment.item_id === null ? "all" : `item_${comment.item_id}`;
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(comment);
    });

    res.json({
      post_id: postId,
      total: rows.length,
      comments: grouped,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /comments/counts?post_id=123
 * 取得各 item 的留言數量
 */
router.get(
  "/counts",
  async (req: Request, res: Response, next: NextFunction) => {
    const postId = Number(req.query.post_id);

    if (!postId || isNaN(postId)) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Valid post_id is required"),
      );
    }

    try {
      const session = await getUserFromCookie(req);
      if (!(await isPostVisibleTo(dbPool, postId, session?.userId))) {
        return next(new HttpError(404, "POST_NOT_FOUND", "Post not found"));
      }

      const [rows] = await dbPool.execute<RowDataPacket[]>(
        `SELECT 
        item_id,
        COUNT(*) as count
      FROM comments
      WHERE post_id = ? AND is_deleted = 0
      GROUP BY item_id`,
        [postId],
      );

      const counts: Record<string, number> = { all: 0 };

      rows.forEach((row) => {
        const key = row.item_id === null ? "all" : `item_${row.item_id}`;
        counts[key] = row.count;
      });

      res.json({ post_id: postId, counts });
    } catch (err) {
      return next(err);
    }
  },
);

// GET /comments/:id - Get single comment (for context)
router.get("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const commentId = req.params.id;
    // 留言所屬貼文看不到時，留言也當作不存在
    const session = await getUserFromCookie(req);
    const visibility = await viewerVisibility(dbPool, session?.userId);
    const [rows] = await dbPool.execute<CommentRow[]>(
      `SELECT c.id, c.post_id, c.item_id FROM comments c
       JOIN posts p ON p.id = c.post_id
       WHERE c.id = ? AND ${visibility.sql}`,
      [commentId, ...visibility.params],
    );

    if (rows.length === 0) {
      return next(new HttpError(404, "COMMENT_NOT_FOUND", "Comment not found"));
    }

    return res.json({ comment: rows[0] });
  } catch (error) {
    return next(error);
  }
});

/**
 * PUT /comments/:id
 * 編輯留言（需驗證資源擁有者或管理員角色）
 */
router.put(
  "/:id",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    const commentId = Number(req.params.id);
    const userId = req.user!.userId;
    const userRole = req.user!.role;
    const { content } = req.body;

    if (isNaN(commentId)) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid comment ID"));
    }

    if (!content || !content.trim()) {
      return next(
        new HttpError(400, "COMMENT_EMPTY", "Comment content cannot be empty"),
      );
    }

    try {
      const [rows] = await dbPool.execute<CommentRow[]>(
        "SELECT id, user_id, is_deleted FROM comments WHERE id = ?",
        [commentId],
      );

      if (rows.length === 0 || rows[0].is_deleted === 1) {
        return next(
          new HttpError(404, "COMMENT_NOT_FOUND", "Comment not found"),
        );
      }

      const comment = rows[0];
      if (comment.user_id !== userId && userRole !== "admin") {
        return next(
          new HttpError(
            403,
            "FORBIDDEN",
            "Forbidden: You are not the owner of this comment",
          ),
        );
      }

      await dbPool.execute("UPDATE comments SET content = ? WHERE id = ?", [
        content.trim(),
        commentId,
      ]);

      return res.status(200).json({
        message: "Comment updated successfully",
        commentId,
        content: content.trim(),
      });
    } catch (error) {
      return next(error);
    }
  },
);

/**
 * DELETE /comments/:id
 * 刪除留言（Soft Delete，需驗證資源擁有者或管理員角色）
 */
router.delete(
  "/:id",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    const commentId = Number(req.params.id);
    const userId = req.user!.userId;
    const userRole = req.user!.role;

    if (isNaN(commentId)) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid comment ID"));
    }

    try {
      const [rows] = await dbPool.execute<CommentRow[]>(
        "SELECT id, user_id, is_deleted FROM comments WHERE id = ?",
        [commentId],
      );

      if (rows.length === 0 || rows[0].is_deleted === 1) {
        return next(
          new HttpError(404, "COMMENT_NOT_FOUND", "Comment not found"),
        );
      }

      const comment = rows[0];
      if (comment.user_id !== userId && userRole !== "admin") {
        return next(
          new HttpError(
            403,
            "FORBIDDEN",
            "Forbidden: You are not the owner of this comment",
          ),
        );
      }

      await dbPool.execute("UPDATE comments SET is_deleted = 1 WHERE id = ?", [
        commentId,
      ]);

      return res.status(200).json({
        message: "Comment deleted successfully",
        commentId,
      });
    } catch (error) {
      return next(error);
    }
  },
);

export default router;

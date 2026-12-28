// routes/comments.ts
import express, { Request, Response, NextFunction } from "express";
import { RowDataPacket, ResultSetHeader } from "mysql2";
import dbPool from "./utils/db";
import { withTransaction } from "./utils/transaction";
import { createNotification } from "./utils/notificationService";
import { enqueueUserVectorUpdate } from "./queue/queues";
import { requireAuth, requireVerifiedEmail } from "./middleware/auth";
import { HttpError } from "./utils/httpError";
import { asyncHandler } from "./utils/asyncHandler";
import { PostIdSchema } from "./utils/idSchemas";
import { getUserFromRequest } from "./session";
import { isPostVisibleTo, viewerVisibility } from "./services/postVisibility";
import {
  maskOrgComments,
  orgSideNameFor,
  orgSideUserIds,
} from "./services/orgPublisher";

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
  requireVerifiedEmail,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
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

    const insertedId = await withTransaction(async (connection) => {
      // Serialize replies with subtree deletion before reading the parent.
      await connection.execute("SELECT id FROM posts WHERE id = ? FOR UPDATE", [
        post_id,
      ]);
      // 看不到的組織貼文與不存在一樣（ADR 0003）：不能留言，也不會通知
      if (!(await isPostVisibleTo(connection, post_id, effectiveUserId))) {
        throw new HttpError(404, "POST_NOT_FOUND", "Post not found");
      }

      // 如果指定了 item_id，驗證該 item 屬於這個 post
      if (item_id) {
        const [itemRows] = await connection.execute<RowDataPacket[]>(
          "SELECT id FROM items WHERE id = ? AND post_id = ?",
          [item_id, post_id],
        );
        if (itemRows.length === 0) {
          throw new HttpError(
            400,
            "INVALID_REQUEST",
            "Item not found in this post",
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
         WHERE id = ? AND is_deleted = 0 FOR UPDATE`,
          [parent_id],
        );

        if (parentRows.length === 0) {
          throw new HttpError(
            404,
            "COMMENT_NOT_FOUND",
            "Parent comment not found",
          );
        }

        const parent = parentRows[0];

        // 驗證父留言屬於同一篇 post
        if (parent.post_id !== post_id) {
          throw new HttpError(
            400,
            "INVALID_REQUEST",
            "Parent comment not in this post",
          );
        }

        // 子留言繼承父留言的 item_id
        effectiveItemId = parent.item_id;

        // 深度限制
        if (parent.depth >= 10) {
          throw new HttpError(
            400,
            "REPLY_DEPTH_EXCEEDED",
            "Maximum reply depth exceeded",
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

      return insertedId;
    });

    const [newCommentRows] = await dbPool.execute<CommentRow[]>(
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
      const [postRows] = await dbPool.execute<RowDataPacket[]>(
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
          const [parentComment] = await dbPool.execute<RowDataPacket[]>(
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
              //* 組織方回覆留言：非該組織成員收到的是組織名義、沒有個人寄件人（ADR 0004）
              const orgSide = await orgSideUserIds(dbPool, post_id);
              const orgName = orgSide.has(effectiveUserId)
                ? await orgSideNameFor(
                    dbPool,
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
  }),
);

/**
 * GET /comments?post_id=123
 * GET /comments?post_id=123&item_id=1
 * GET /comments?post_id=123&item_id=all
 *
 * 🔥 修改：JOIN users 表獲取 public_id
 */
router.get(
  "/",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const postId = Number(req.query.post_id);
    const itemIdParam = req.query.item_id;

    if (!postId || isNaN(postId)) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Valid post_id is required"),
      );
    }

    const session = await getUserFromRequest(req);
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
  }),
);

/**
 * GET /comments/counts?post_id=123
 * 取得各 item 的留言數量
 */
router.get(
  "/counts",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const postId = Number(req.query.post_id);

    if (!postId || isNaN(postId)) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Valid post_id is required"),
      );
    }

    const session = await getUserFromRequest(req);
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
  }),
);

// GET /comments/:id - Get single comment (for context)
router.get(
  "/:id",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const commentId = req.params.id;
    // 留言所屬貼文看不到時，留言也當作不存在
    const session = await getUserFromRequest(req);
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
  }),
);

/**
 * PUT /comments/:id
 * 編輯留言（需驗證資源擁有者或管理員角色）
 */
router.put(
  "/:id",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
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

    const [rows] = await dbPool.execute<CommentRow[]>(
      "SELECT id, user_id FROM comments WHERE id = ? AND is_deleted = 0",
      [commentId],
    );

    if (rows.length === 0) {
      return next(new HttpError(404, "COMMENT_NOT_FOUND", "Comment not found"));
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

    const [result] = await dbPool.execute<ResultSetHeader>(
      "UPDATE comments SET content = ? WHERE id = ? AND is_deleted = 0",
      [content.trim(), commentId],
    );
    if (result.affectedRows === 0) {
      return next(new HttpError(404, "COMMENT_NOT_FOUND", "Comment not found"));
    }

    return res.status(200).json({
      message: "Comment updated successfully",
      commentId,
      content: content.trim(),
    });
  }),
);

/**
 * DELETE /comments/:id
 * 刪除留言（Soft Delete，需驗證資源擁有者或管理員角色）
 */
router.delete(
  "/:id",
  requireAuth,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const commentId = Number(req.params.id);
    const userId = req.user!.userId;
    const userRole = req.user!.role;

    if (isNaN(commentId)) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid comment ID"));
    }

    await withTransaction(async (connection) => {
      const [locations] = await connection.execute<CommentRow[]>(
        "SELECT post_id FROM comments WHERE id = ? AND is_deleted = 0",
        [commentId],
      );
      if (locations.length === 0) {
        throw new HttpError(404, "COMMENT_NOT_FOUND", "Comment not found");
      }

      // POST takes the same lock: no reply can appear after its ancestor is hidden.
      await connection.execute("SELECT id FROM posts WHERE id = ? FOR UPDATE", [
        locations[0].post_id,
      ]);
      const [rows] = await connection.execute<CommentRow[]>(
        "SELECT id, user_id, parent_id FROM comments WHERE id = ? AND is_deleted = 0 FOR UPDATE",
        [commentId],
      );
      if (rows.length === 0) {
        throw new HttpError(404, "COMMENT_NOT_FOUND", "Comment not found");
      }
      const comment = rows[0];
      if (comment.user_id !== userId && userRole !== "admin") {
        throw new HttpError(
          403,
          "FORBIDDEN",
          "Forbidden: You are not the owner of this comment",
        );
      }

      // Descendants already disappear from the tree. Soft-delete them too so
      // the per-row stats trigger counts exactly the comments still displayed.
      await connection.execute(
        `WITH RECURSIVE subtree AS (
          SELECT id FROM comments WHERE id = ?
          UNION ALL
          SELECT c.id FROM comments c JOIN subtree s ON c.parent_id = s.id
          WHERE c.post_id = ?
        )
        UPDATE comments c JOIN subtree s ON s.id = c.id
        SET c.is_deleted = 1
        WHERE c.is_deleted = 0`,
        [commentId, locations[0].post_id],
      );
      if (comment.parent_id !== null) {
        await connection.execute(
          "UPDATE comments SET reply_count = GREATEST(reply_count - 1, 0) WHERE id = ?",
          [comment.parent_id],
        );
      }
    });

    return res.status(200).json({
      message: "Comment deleted successfully",
      commentId,
    });
  }),
);

export default router;

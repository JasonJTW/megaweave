//* posts.ts

import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import dotenv from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import {
  requireAuth,
  requireVerifiedEmail,
  requireRole,
  AuthenticatedRequest,
} from "./middleware/auth";
import likeRouter from "./like";
import { getUserFromRequest } from "./session";
import { postService } from "./services/postService";
import { feedService } from "./services/feedService";
import {
  FEED_STRATEGY_HEADER,
  resolveFeedStrategy,
} from "./benchmark/feedStrategy";
import type { PostType } from "./types/post";
import { enqueueUserVectorUpdate } from "./queue/queues";
import { MAX_IMAGE_UPLOAD_BYTES } from "./queue/concurrency";
import { defaultImageStorage } from "./storage/ImageStorage";
import { HttpError } from "./utils/httpError";
import { PaginationQuerySchema } from "./utils/paginationSchema";
import { PostStagingKeysSchema } from "./utils/idSchemas";
import { asyncHandler } from "./utils/asyncHandler";
import dbPool from "./utils/db";
import { maskOrgPublishers } from "./services/orgPublisher";

dotenv.config();

const router = Router();
const UPLOAD_IMAGE_LIMIT = process.env.UPLOAD_IMAGE_LIMIT || "5";

/// Post public_id (UUID) validation，避免非 UUID 字串打到 MySQL
const PublicIdSchema = z.string().uuid();

/// Post validation Schema
const ItemSchema = z.object({
  title: z.string().min(1, "Item title is required").max(20, "Title too long"),
  quantity: z.number().int().min(1, "Quantity must be at least 1"),
});

/// 同篇貼文的物品：最多 20 件，標題 trim 後不分大小寫唯一（使用者輸入錯誤 → VALIDATION_FAILED）
function itemListSchema<T extends z.ZodType<{ title: string }>>(item: T) {
  return z
    .array(item)
    .max(20, "At most 20 items are allowed")
    .refine(
      (items) => {
        const titles = items.map((i) => i.title.trim().toLowerCase());
        return new Set(titles).size === titles.length;
      },
      { message: "Item titles must be unique" },
    );
}

/// 編輯時帶 id 的物品就地更新，沒有 id 的是新增（#120）。既有物品可以送 0：
/// 是不是本來就用完，由 postService 對鎖定的列檢查（#379）
const EditItemSchema = ItemSchema.extend({
  id: z.number().int().positive().optional(),
  quantity: z.number().int().min(0),
}).refine((item) => item.id !== undefined || item.quantity >= 1, {
  path: ["quantity"],
  message: "Quantity must be at least 1",
});

/// 物品 id 是 client 帶回的，不是使用者輸入：格式不對是 client bug → INVALID_REQUEST，不是 VALIDATION_FAILED
const EditItemIdsSchema = z
  .array(z.looseObject({ id: EditItemSchema.shape.id }))
  .optional();

/// staging key 也是 client 從 presigned-urls 帶回的 → INVALID_REQUEST
const StagingKeysSchema = PostStagingKeysSchema.optional();

const CreatePostSchema = z.object({
  title: z
    .string()
    .min(5, "Title must be at least 5 characters")
    .max(60, "Title too long"),
  content: z
    .string()
    .min(3, "Content must be at least 3 characters")
    .max(1000, "Content too long"),
  status: z.enum(["active", "inactive"]).default("active"),
  place_id: z.string().optional(),
  location_name: z.string().optional(),
  location_url: z.string().optional(),
  full_address: z.string().optional(),
  province: z.string().optional(),
  city: z.string().optional(),
  route: z.string().optional(),
  zip: z.string().optional(),
  zip_code: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  type: z.enum(["wish", "share", "commons"] as [PostType, ...PostType[]]),
  tags: z.string().max(500).optional(),
  categoryId: z.number().int().positive("Invalid category ID"),
  conditionLevel: z.number().int().min(1).max(5, "Condition level must be 1-5"),
  expiresAt: z.string().datetime(),
  items: itemListSchema(ItemSchema)
    .min(1, "At least one item is required")
    .optional(),
  stagingKeys: StagingKeysSchema,
});

type CreatePostSchemaType = z.infer<typeof CreatePostSchema>;

const PresignedUrlsSchema = z.object({
  files: z
    .array(
      z.object({
        filename: z.string().min(1, "Filename is required"),
        contentType: z
          .string()
          .regex(/^image\//, "Content type must be an image"),
        size: z.number().int().positive(),
      }),
    )
    .min(1, "At least one file is required")
    .max(
      parseInt(UPLOAD_IMAGE_LIMIT),
      `Cannot exceed ${UPLOAD_IMAGE_LIMIT} files`,
    ),
});

// Public sitemap data is separate from the full feed/detail read model.
router.get(
  "/sitemap",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const input = z
      .object({
        cursor: z.string().uuid().optional(),
        limit: z
          .string()
          .regex(/^[1-9]\d*$/)
          .transform(Number)
          .pipe(z.number().int().max(10000))
          .optional(),
      })
      .strict()
      .safeParse(req.query);
    if (!input.success) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Invalid sitemap pagination"),
      );
    }
    res.json(await postService.listSitemapPosts(input.data));
  }),
);

//* Presigned URLs API for client-direct S3 staging upload
router.post(
  "/presigned-urls",
  requireAuth,
  requireVerifiedEmail,
  asyncHandler(
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const validationResult = PresignedUrlsSchema.safeParse(req.body);
        if (!validationResult.success) {
          return next(
            new HttpError(
              400,
              "INVALID_REQUEST",
              "Invalid image upload request",
            ),
          );
        }
        const { files } = validationResult.data;
        if (files.some((file) => file.size > MAX_IMAGE_UPLOAD_BYTES)) {
          return next(
            new HttpError(400, "IMAGE_TOO_LARGE", "Image is too large", {
              maxMb: MAX_IMAGE_UPLOAD_BYTES / 1024 / 1024,
            }),
          );
        }
        const urls = await Promise.all(
          files.map(async (file) => {
            // Only an extension that PostStagingKeysSchema accepts; the worker reads the real format
            const ext =
              path.extname(file.filename).match(/^\.\w+$/)?.[0] ?? ".webp";
            const stagingKey = `staging/posts/${Date.now()}-${randomUUID()}${ext}`;
            const presignedUrl =
              await defaultImageStorage.getPresignedUploadUrl(
                stagingKey,
                file.contentType,
                300,
                file.size,
              );
            return {
              stagingKey,
              presignedUrl,
            };
          }),
        );
        res.status(200).json({ urls });
      } catch (error) {
        return next(error);
      }
    },
  ),
);

//* Create post API
router.post(
  "/",
  requireAuth,
  requireVerifiedEmail,
  asyncHandler(
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const userId = req.user!.userId;

      let validationResult: CreatePostSchemaType;
      try {
        const postData = {
          ...req.body,
          categoryId:
            typeof req.body.categoryId === "string"
              ? parseInt(req.body.categoryId)
              : req.body.categoryId,
          conditionLevel:
            typeof req.body.conditionLevel === "string"
              ? parseInt(req.body.conditionLevel)
              : req.body.conditionLevel,
          expiresAt: req.body.expiresAt || req.body.expires_at,
          lat:
            req.body.lat !== undefined &&
            req.body.lat !== null &&
            req.body.lat !== ""
              ? parseFloat(req.body.lat)
              : undefined,
          lng:
            req.body.lng !== undefined &&
            req.body.lng !== null &&
            req.body.lng !== ""
              ? parseFloat(req.body.lng)
              : undefined,
          items:
            typeof req.body.items === "string"
              ? JSON.parse(req.body.items)
              : req.body.items,
          stagingKeys:
            typeof req.body.stagingKeys === "string"
              ? JSON.parse(req.body.stagingKeys)
              : req.body.stagingKeys,
        };

        if (!StagingKeysSchema.safeParse(postData.stagingKeys).success) {
          return next(
            new HttpError(400, "INVALID_REQUEST", "Invalid staging keys"),
          );
        }
        validationResult = CreatePostSchema.parse(postData);
      } catch (error) {
        return next(error);
      }

      try {
        const newPost = await postService.createPost(userId, validationResult);

        res.status(201).json({
          message: "Post created successfully",
          post: newPost,
        });
      } catch (error: unknown) {
        if (error instanceof Error && error.message === "INVALID_CATEGORY") {
          return next(
            new HttpError(400, "INVALID_CATEGORY", "Invalid category"),
          );
        }
        return next(error);
      }
    },
  ),
);

// Get all posts api
router.get(
  "/",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const pagination = PaginationQuerySchema.safeParse(req.query);
    if (!pagination.success) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid pagination"));
    }
    const { page, limit = 10 } = pagination.data;
    const category_id = req.query.category_id as string;
    const location = req.query.location as string;
    const city = req.query.city as string;
    const province = req.query.province as string;
    const status = (req.query.status as string) || "active";
    const search = req.query.search as string;
    const type = req.query.type as string;

    const result = await postService.listPosts({
      page,
      limit,
      category_id,
      location,
      city,
      province,
      status,
      search,
      type,
    });
    //* 組織物品以組織名義顯示，不出現窗口個人帳號（#140、ADR 0004）
    await maskOrgPublishers(dbPool, result.posts);

    res.status(200).json(result);
  }),
);

// 🌟 統一推薦 Feed API (Unified Hybrid Feed)
// GET /api/posts/feed?page=1&limit=20&type=share&category_id=1&lat=25.033&lng=121.565
router.get(
  "/feed",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const t0 = performance.now();
    try {
      const tSessionStart = performance.now();
      const session = await getUserFromRequest(req);
      const userId = session?.userId;
      const tSession = performance.now() - tSessionStart;

      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 20;
      const type = req.query.type as string | undefined;
      const category_id = req.query.category_id
        ? parseInt(req.query.category_id as string)
        : undefined;
      const search = req.query.search as string | undefined;
      const location = req.query.location as string | undefined;
      const city = req.query.city as string | undefined;
      const province = req.query.province as string | undefined;
      const lat = req.query.lat
        ? parseFloat(req.query.lat as string)
        : undefined;
      const lng = req.query.lng
        ? parseFloat(req.query.lng as string)
        : undefined;
      const radius = req.query.radius
        ? parseFloat(req.query.radius as string)
        : undefined;
      const mode = req.query.mode as string | undefined;
      // 只有 benchmark 目標會回傳策略（並回應標頭讓 runner 確認實際採用的策略）；production 恆為 null
      const benchmarkStrategy = resolveFeedStrategy(
        req.headers[FEED_STRATEGY_HEADER],
      );
      if (benchmarkStrategy)
        res.setHeader(FEED_STRATEGY_HEADER, benchmarkStrategy);

      const tFeedStart = performance.now();
      const result = await feedService.getFeed({
        userId,
        page,
        limit,
        type,
        category_id,
        search,
        location,
        city,
        province,
        lat,
        lng,
        radius,
        mode,
        fullHydrationBaseline: benchmarkStrategy === "full-hydration",
      });
      await maskOrgPublishers(dbPool, result.posts, { viewerUserId: userId });
      const tFeed = performance.now() - tFeedStart;
      const tTotal = performance.now() - t0;

      res.setHeader(
        "Server-Timing",
        `session;dur=${tSession.toFixed(1)}, feed;dur=${tFeed.toFixed(1)}, total;dur=${tTotal.toFixed(1)}`,
      );

      res.status(200).json(result);
    } catch (error) {
      if (error instanceof Error && error.message === "SEARCH_QUERY_TOO_LONG") {
        return next(
          new HttpError(
            400,
            "SEARCH_QUERY_TOO_LONG",
            "Search query must be 300 characters or fewer",
          ),
        );
      }
      return next(error);
    }
  }),
);

//* Edit post API (PUT /:id using public_id)
const EditPostSchema = CreatePostSchema.partial().extend({
  items: itemListSchema(EditItemSchema)
    .min(1, "At least one item is required")
    .optional(),
  expiresAt: z.string().datetime().optional().nullable(),
  deleteImageIds: z.array(z.number().int().positive()).optional(),
});

type EditPostSchemaType = z.infer<typeof EditPostSchema>;

router.put(
  "/:id",
  requireAuth,
  asyncHandler(
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const publicId = req.params.id;
      const userId = req.user!.userId;

      if (!publicId) {
        return next(new HttpError(400, "INVALID_REQUEST", "Invalid post ID"));
      }

      let incoming: EditPostSchemaType;
      try {
        const deleteImageIdsRaw =
          req.body.deleteImageIds || req.body.deletedImageIds;
        const raw = {
          ...req.body,
          ...(req.body.categoryId !== undefined && {
            categoryId:
              typeof req.body.categoryId === "string"
                ? parseInt(req.body.categoryId)
                : req.body.categoryId,
          }),
          ...(req.body.conditionLevel !== undefined && {
            conditionLevel:
              typeof req.body.conditionLevel === "string"
                ? parseInt(req.body.conditionLevel)
                : req.body.conditionLevel,
          }),
          ...(req.body.lat !== undefined &&
            req.body.lat !== null &&
            req.body.lat !== "" && {
              lat: parseFloat(req.body.lat),
            }),
          ...(req.body.lng !== undefined &&
            req.body.lng !== null &&
            req.body.lng !== "" && {
              lng: parseFloat(req.body.lng),
            }),
          ...(req.body.expiresAt === "" && { expiresAt: null }),
          ...(req.body.items !== undefined && {
            items:
              typeof req.body.items === "string"
                ? JSON.parse(req.body.items)
                : req.body.items,
          }),
          ...(deleteImageIdsRaw !== undefined && {
            deleteImageIds:
              typeof deleteImageIdsRaw === "string"
                ? JSON.parse(deleteImageIdsRaw)
                : deleteImageIdsRaw,
          }),
          ...(req.body.stagingKeys !== undefined && {
            stagingKeys:
              typeof req.body.stagingKeys === "string"
                ? JSON.parse(req.body.stagingKeys)
                : req.body.stagingKeys,
          }),
        };
        if (!EditItemIdsSchema.safeParse(raw.items).success) {
          return next(
            new HttpError(400, "INVALID_REQUEST", "Invalid item ids"),
          );
        }
        if (!StagingKeysSchema.safeParse(raw.stagingKeys).success) {
          return next(
            new HttpError(400, "INVALID_REQUEST", "Invalid staging keys"),
          );
        }
        incoming = EditPostSchema.parse(raw);
      } catch (error) {
        return next(error);
      }

      const userRole = req.user!.role;
      try {
        const updatedPost = await postService.updatePost(
          publicId,
          userId,
          incoming,
          userRole,
        );

        res.status(200).json({
          message: "Post updated successfully",
          post: updatedPost,
        });
      } catch (error: unknown) {
        if (error instanceof Error) {
          if (error.message === "POST_NOT_FOUND") {
            return next(new HttpError(404, "POST_NOT_FOUND", "Post not found"));
          }
          if (error.message === "FORBIDDEN") {
            return next(
              new HttpError(
                403,
                "FORBIDDEN",
                "Forbidden: You are not the owner of this post",
              ),
            );
          }
          if (error.message === "INVALID_CATEGORY") {
            return next(
              new HttpError(400, "INVALID_CATEGORY", "Invalid category"),
            );
          }
        }
        return next(error);
      }
    },
  ),
);

// Delete post api
router.delete(
  "/:id",
  requireAuth,
  asyncHandler(
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const publicId = req.params.id;
        const userId = req.user!.userId;
        const userRole = req.user!.role;

        if (!publicId) {
          return next(new HttpError(400, "INVALID_REQUEST", "Invalid post ID"));
        }

        await postService.deletePost(publicId, userId, userRole);

        res.status(200).json({ message: "Post deleted successfully" });
      } catch (error) {
        if (error instanceof Error) {
          if (error.message === "POST_NOT_FOUND") {
            return next(new HttpError(404, "POST_NOT_FOUND", "Post not found"));
          }
          if (error.message === "FORBIDDEN") {
            return next(
              new HttpError(
                403,
                "FORBIDDEN",
                "Forbidden: You are not the owner of this post",
              ),
            );
          }
        }
        return next(error);
      }
    },
  ),
);

//* Get user's viewed posts history API (GET /history)
// 必須註冊在 GET /:id 之前，否則 "history" 會被當成 public_id
router.get(
  "/history",
  requireAuth,
  asyncHandler(
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const userId = req.user!.userId;
      const pagination = PaginationQuerySchema.safeParse(req.query);
      if (!pagination.success) {
        return next(
          new HttpError(400, "INVALID_REQUEST", "Invalid pagination"),
        );
      }
      const { page, limit = 20 } = pagination.data;

      const result = await postService.getViewedPosts(userId, page, limit);
      await maskOrgPublishers(dbPool, result.posts, { viewerUserId: userId });
      res.status(200).json(result);
    },
  ),
);

//* Get post details api (using public_id)
router.get(
  "/:id",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const parsedId = PublicIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid post ID"));
    }
    const publicId = parsedId.data;

    const session = await getUserFromRequest(req);
    const currentUserId = session?.userId;
    // 只信任 Express 解析後的 req.ip（trust proxy），client 自帶的 X-Forwarded-For 可偽造
    const viewerIp = req.ip || "unknown_ip";

    const post = await postService.getPostByPublicId(publicId, {
      currentUserId,
      viewerIp,
    });

    if (!post) {
      return next(new HttpError(404, "POST_NOT_FOUND", "Post not found"));
    }

    // 🧠 登入使用者看非自己的貼文 → 觸發興趣向量更新（fire-and-forget）
    if (currentUserId && post.user_id !== currentUserId) {
      enqueueUserVectorUpdate({
        userId: currentUserId,
        postId: post.id,
        action: "view",
      }).catch((err) =>
        console.error("Failed to enqueue user-vector (view):", err),
      );
    }

    //* 經手窗口本人看自己的物品時不遮（編輯、刪除按鈕依 user_id 判斷）
    const [shown] = await maskOrgPublishers(dbPool, [post], {
      viewerUserId: currentUserId,
    });
    res.status(200).json({ post: shown });
  }),
);

//* Manual Trigger Embedding API (POST /:id/embedding)
// 安全防護：限管理員 (admin) 角色可手動呼叫，嚴格防止一般用戶調用消耗 OpenAI Credits
router.post(
  "/:id/embedding",
  requireAuth,
  requireRole("admin"),
  asyncHandler(
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const idOrPublicId = req.params.id;
        let postId = parseInt(idOrPublicId);
        if (isNaN(postId)) {
          const resolved = await postService.getPostIdByPublicId(idOrPublicId);
          if (!resolved) {
            return next(new HttpError(404, "POST_NOT_FOUND", "Post not found"));
          }
          postId = resolved;
        }

        const result = await postService.generatePostEmbeddingSync(postId);

        return res.status(200).json({
          message: `Embedding generated and saved successfully for post #${postId}`,
          postId,
          ...result,
        });
      } catch (error: unknown) {
        if (error instanceof Error && error.message === "POST_NOT_FOUND") {
          return next(new HttpError(404, "POST_NOT_FOUND", "Post not found"));
        }
        return next(error);
      }
    },
  ),
);

router.use("/:postId/like", likeRouter);

export default router;

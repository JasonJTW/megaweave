//* mirror.ts
//* API for the fb-mirror job (ADR 0015). A Mirrored Post is addressed by its Source Post id:
//*   PUT   /posts/:sourceId  creates it once (201), or returns the existing one (200)
//*   PATCH /posts/:sourceId  records a re-check: { sourceStatus: "open" | "closed" }
//*   GET   /posts            ?due=true → Source Posts due for a re-check
//*                           ?mirroredSince=<ISO> → Source Posts mirrored since then
//*   POST  /image-uploads    presigned staging URLs for a Mirrored Post's images
import path from "node:path";
import { randomUUID } from "node:crypto";
import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { requireMirrorToken, mirrorBotUserId } from "./middleware/mirrorToken";
import { mirrorService } from "./services/mirror/mirrorService";
import { defaultImageStorage } from "./storage/ImageStorage";
import { asyncHandler } from "./utils/asyncHandler";
import { HttpError } from "./utils/httpError";

const router = Router();
router.use(requireMirrorToken);

const IMAGE_LIMIT = parseInt(process.env.UPLOAD_IMAGE_LIMIT || "5");
const MAX_LIST_LIMIT = 500;

const SourceIdSchema = z.string().regex(/^\d{5,32}$/);
const StagingKeySchema = z
  .string()
  .regex(/^staging\/posts\/[\w-]+\.(?:jpe?g|png|webp)$/);

const MirrorPostSchema = z
  .object({
    sourceUrl: z
      .string()
      .url()
      .max(500)
      .startsWith("https://www.facebook.com/"),
    sourceAuthor: z.string().trim().min(1).max(100).optional(),
    title: z.string().min(5).max(60),
    content: z.string().min(3).max(1000),
    type: z.enum(["share", "wish"]),
    categoryId: z.number().int().positive(),
    conditionLevel: z.number().int().min(1).max(5),
    stagingKeys: z.array(StagingKeySchema).max(IMAGE_LIMIT).optional(),
    location: z
      .object({
        placeId: z.string().min(1).max(255),
        fullAddress: z.string().min(1).max(500),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        name: z.string().max(255).optional(),
        url: z.string().url().max(500).optional(),
        province: z.string().max(50).optional(),
        city: z.string().max(50).optional(),
        route: z.string().max(100).optional(),
        zip: z.string().max(10).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const RecheckSchema = z
  .object({ sourceStatus: z.enum(["open", "closed"]) })
  .strict();

const ListQuerySchema = z.union([
  z
    .object({
      due: z.literal("true"),
      limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).default(60),
    })
    .strict(),
  z
    .object({
      mirroredSince: z.string().datetime({ offset: true }),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(MAX_LIST_LIMIT)
        .default(MAX_LIST_LIMIT),
    })
    .strict(),
]);

const ImageUploadsSchema = z
  .object({
    files: z
      .array(
        z
          .object({
            filename: z.string().min(1).max(255),
            contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
          })
          .strict(),
      )
      .min(1)
      .max(IMAGE_LIMIT),
  })
  .strict();

const EXT_BY_TYPE = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
} as const;

function invalid(message: string) {
  return new HttpError(400, "INVALID_REQUEST", message);
}

router.get(
  "/posts",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const query = ListQuerySchema.safeParse(req.query);
    if (!query.success)
      return next(invalid("Pass either due=true or mirroredSince"));

    const sources =
      "due" in query.data
        ? await mirrorService.listDueForRecheck(query.data.limit)
        : await mirrorService.listMirroredSince(
            new Date(query.data.mirroredSince),
            query.data.limit,
          );
    res.json({ sources });
  }),
);

router.put(
  "/posts/:sourceId",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const sourceId = SourceIdSchema.safeParse(req.params.sourceId);
    const body = MirrorPostSchema.safeParse(req.body);
    if (!sourceId.success) return next(invalid("Invalid source id"));
    if (!body.success)
      return next(
        invalid(
          body.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; "),
        ),
      );

    try {
      const { created, source } = await mirrorService.mirror(
        mirrorBotUserId(),
        sourceId.data,
        body.data,
      );
      res.status(created ? 201 : 200).json({ source });
    } catch (error) {
      if (error instanceof Error && error.message === "INVALID_CATEGORY") {
        return next(new HttpError(400, "INVALID_CATEGORY", "Invalid category"));
      }
      throw error;
    }
  }),
);

router.patch(
  "/posts/:sourceId",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const sourceId = SourceIdSchema.safeParse(req.params.sourceId);
    const body = RecheckSchema.safeParse(req.body);
    if (!sourceId.success || !body.success)
      return next(invalid("Invalid source id or sourceStatus"));

    const source = await mirrorService.recordCheck(
      sourceId.data,
      body.data.sourceStatus,
    );
    if (!source)
      return next(
        new HttpError(404, "POST_NOT_FOUND", "Source Post was never mirrored"),
      );
    res.json({ source });
  }),
);

router.post(
  "/image-uploads",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const body = ImageUploadsSchema.safeParse(req.body);
    if (!body.success) return next(invalid("Invalid files"));

    const uploads = await Promise.all(
      body.data.files.map(async (file) => {
        const base = path
          .basename(file.filename, path.extname(file.filename))
          .replace(/[^\w-]/g, "")
          .slice(0, 40);
        const stagingKey = `staging/posts/mirror-${Date.now()}-${randomUUID()}${base ? `-${base}` : ""}${EXT_BY_TYPE[file.contentType]}`;
        const presignedUrl = await defaultImageStorage.getPresignedUploadUrl(
          stagingKey,
          file.contentType,
          300,
        );
        return { stagingKey, presignedUrl };
      }),
    );
    res.status(201).json({ uploads });
  }),
);

export default router;

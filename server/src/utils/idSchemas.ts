//* client 從 API 回應帶回來的 id 與 key：格式錯代表 client bug，呼叫端一律回 INVALID_REQUEST
import { z } from "zod";

/** posts.id：JSON 數字或 multipart 的十進位字串（不吃 true、["5"] 這類被 coerce 成數字的值） */
export const PostIdSchema = z
  .union([z.number(), z.string().regex(/^\d+$/)])
  .transform(Number)
  .pipe(z.number().int().positive());

/** organizations.public_id */
export const OrgIdSchema = z.uuid();

/**
 * Staging keys issued by POST /api/posts/presigned-urls. The image worker reads each key and then
 * deletes it, so a key outside staging/posts/ would copy and delete someone else's image (#253).
 */
export const PostStagingKeysSchema = z
  .array(z.string().regex(/^staging\/posts\/[\w.-]+$/))
  .max(parseInt(process.env.UPLOAD_IMAGE_LIMIT || "5", 10));

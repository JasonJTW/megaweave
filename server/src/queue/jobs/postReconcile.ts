import type { Job } from "bullmq";
import type { RowDataPacket } from "mysql2";
import dbPool from "../../utils/db";
import { getVectorRedisClient, type AppRedisClient } from "../../utils/redis";
import type { PostItemData, PostType } from "../../types/post";
import type {
  MessageUploadImageJobData,
  PostUploadImageJobData,
  PostDeleteImageJobData,
} from "./postImage";
import {
  embeddingQueue,
  enqueuePostEmbedding,
  postImageQueue,
} from "../queues";
import {
  loadPostVectorScope,
  scopeFromRow,
} from "../../services/postVectorScope";
import {
  restorePostVector,
  removeRestoredPostVector,
  type StoredPostVector,
} from "../../services/vectorIndexService";

const EMBEDDING_LIMIT = 100;
const EMBEDDING_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const VECTOR_BATCH_SIZE = 500;
const IMAGE_RETRY_WINDOW_MS = 20 * 60 * 60 * 1000;
const IMAGE_RECONCILE_ATTEMPTS = 3;

type ReportFailure = (postId: number, error: unknown) => void;

interface PostReconciliationDeps {
  enqueueEmbedding?: typeof enqueuePostEmbedding;
  getEmbeddingJob?: (
    jobId: string,
  ) => Promise<Pick<Job, "getState" | "finishedOn" | "remove"> | undefined>;
  redis?: Pick<AppRedisClient, "exists" | "hSet" | "del" | "sendCommand">;
  postImageQueue?: {
    getFailed: () => Promise<
      Pick<
        Job<
          | PostUploadImageJobData
          | PostDeleteImageJobData
          | MessageUploadImageJobData
        >,
        "name" | "timestamp" | "data" | "updateData" | "retry"
      >[]
    >;
  };
}

interface MissingEmbeddingRow extends RowDataPacket {
  id: number;
  created_at: Date;
  title: string;
  content: string;
  type: PostType;
  category_id: number;
  condition_level: number;
  tags: string | null;
  city: string | null;
  province: string | null;
}

interface ItemRow extends RowDataPacket, PostItemData {
  post_id: number;
}

async function requeueMissingEmbeddings(
  enqueueEmbedding: typeof enqueuePostEmbedding,
  getEmbeddingJob: NonNullable<PostReconciliationDeps["getEmbeddingJob"]>,
  reportFailure: ReportFailure,
): Promise<number> {
  let requeued = 0;
  let cursor: { createdAt: Date; id: number } | undefined;
  while (requeued < EMBEDDING_LIMIT) {
    const [posts] = await dbPool.query<MissingEmbeddingRow[]>(
      `SELECT p.id, p.created_at, p.title, p.content, p.type, p.category_id, p.condition_level,
              p.tags, l.city, l.province
       FROM posts p LEFT JOIN locations l ON l.id = p.location_id
       WHERE p.deleted_at IS NULL AND p.status = 'active' AND p.embedding IS NULL
         AND p.created_at < NOW() - INTERVAL 5 MINUTE
         ${cursor ? "AND (p.created_at > ? OR (p.created_at = ? AND p.id > ?))" : ""}
       ORDER BY p.created_at ASC, p.id ASC LIMIT 100`,
      cursor ? [cursor.createdAt, cursor.createdAt, cursor.id] : [],
    );
    if (posts.length === 0) break;

    const eligible: MissingEmbeddingRow[] = [];
    const jobsToRemove = new Map<number, Pick<Job, "remove">>();
    for (const post of posts) {
      try {
        const job = await getEmbeddingJob(`reconcile-embedding-${post.id}`);
        if (job) {
          const state = await job.getState();
          if (state !== "completed" && state !== "failed") continue;
          // A failed job without a finish timestamp cannot safely be treated as cooled down.
          if (
            state === "failed" &&
            (job.finishedOn === undefined ||
              Date.now() - job.finishedOn < EMBEDDING_COOLDOWN_MS)
          )
            continue;
          jobsToRemove.set(post.id, job);
        }
        eligible.push(post);
      } catch (error) {
        reportFailure(post.id, error);
      }
    }

    if (eligible.length > 0) {
      const [items] = await dbPool.query<ItemRow[]>(
        `SELECT post_id, title, quantity FROM items WHERE post_id IN (${eligible.map(() => "?").join(",")}) ORDER BY id ASC`,
        eligible.map((post) => post.id),
      );
      const itemsByPost = new Map<number, PostItemData[]>();
      for (const item of items) {
        const postItems = itemsByPost.get(item.post_id) ?? [];
        postItems.push({ title: item.title, quantity: item.quantity });
        itemsByPost.set(item.post_id, postItems);
      }

      for (const post of eligible) {
        if (requeued === EMBEDDING_LIMIT) break;
        try {
          await jobsToRemove.get(post.id)?.remove();
          await enqueueEmbedding(
            {
              postId: post.id,
              post: {
                title: post.title,
                content: post.content,
                type: post.type,
                categoryId: post.category_id,
                conditionLevel: post.condition_level,
                tags: post.tags,
                items: itemsByPost.get(post.id) ?? [],
                city: post.city,
                province: post.province,
              },
            },
            {
              jobId: `reconcile-embedding-${post.id}`,
              backoff: { type: "exponential", delay: 60_000 },
            },
          );
          requeued++;
        } catch (error) {
          reportFailure(post.id, error);
        }
      }
    }
    const last = posts[posts.length - 1];
    cursor = { createdAt: last.created_at, id: last.id };
  }
  return requeued;
}

/** Lock and reload before publication; keep the lock through post-write scope revalidation. */
async function restoreAndRevalidateVector(
  redis: NonNullable<PostReconciliationDeps["redis"]>,
  postId: number,
): Promise<boolean> {
  const connection = await dbPool.getConnection();
  let restoredPost: StoredPostVector | undefined;
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute<StoredPostVector[]>(
      `SELECT id, type, org_id, audience_tier, embedding FROM posts
       WHERE id = ? AND deleted_at IS NULL AND embedding IS NOT NULL FOR UPDATE`,
      [postId],
    );
    const post = rows[0];
    if (post && (await restorePostVector(redis, post))) {
      restoredPost = post;
      const scope = await loadPostVectorScope(connection, postId);
      if (scope === null) {
        await redis.del(`post:${postId}`);
      } else if (scope !== scopeFromRow(post)) {
        await redis.hSet(`post:${postId}`, { scope });
      }
    }
    await connection.commit();
    return restoredPost !== undefined;
  } catch (error) {
    // Redis does not roll back with MySQL. Remove only the exact hash we published;
    // a concurrent embedding writer may already have replaced it with newer data.
    try {
      if (restoredPost) await removeRestoredPostVector(redis, restoredPost);
    } finally {
      await connection.rollback();
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function restoreMissingVectors(
  redis: NonNullable<PostReconciliationDeps["redis"]>,
  reportFailure: ReportFailure,
): Promise<number> {
  let cursor = 0;
  let restored = 0;
  while (true) {
    const [posts] = await dbPool.query<(RowDataPacket & { id: number })[]>(
      `SELECT id FROM posts
       WHERE deleted_at IS NULL AND embedding IS NOT NULL AND id > ?
       ORDER BY id ASC LIMIT ${VECTOR_BATCH_SIZE}`,
      [cursor],
    );
    if (posts.length === 0) return restored;
    for (const post of posts) {
      try {
        if (
          !(await redis.exists(`post:${post.id}`)) &&
          (await restoreAndRevalidateVector(redis, post.id))
        ) {
          restored++;
        }
      } catch (error) {
        reportFailure(post.id, error);
      }
    }
    cursor = posts[posts.length - 1].id;
  }
}

async function retryFailedImageUploads(
  queue: NonNullable<PostReconciliationDeps["postImageQueue"]>,
  reportFailure: ReportFailure,
): Promise<number> {
  let retried = 0;
  const jobs = await queue.getFailed();
  for (const job of jobs) {
    if (job.name !== "upload-images" || !("postId" in job.data)) continue;
    const attempts = job.data.reconcileAttempts ?? 0;
    // Requeue failures reuse the reservation until the upload worker starts it.
    const usedAttempts = Math.max(
      0,
      attempts - (job.data.reconcileAttemptPending ? 1 : 0),
    );
    const canUpload =
      Date.now() - job.timestamp < IMAGE_RETRY_WINDOW_MS &&
      usedAttempts < IMAGE_RECONCILE_ATTEMPTS;
    // Cleanup must survive both the staging lifetime and the upload retry cap.
    if (!canUpload && attempts === 0 && !job.data.cleanupFiles?.length)
      continue;
    try {
      const [images] = await dbPool.execute<
        (RowDataPacket & { s3_key: string })[]
      >(
        `SELECT i.s3_key FROM images i JOIN posts p ON p.id = i.post_id
         WHERE i.post_id = ? AND p.deleted_at IS NULL`,
        [job.data.postId],
      );
      const currentKeys = new Set(images.map((image) => image.s3_key));
      const cleanup = new Map(
        (job.data.cleanupFiles ?? []).map((file) => [file.s3Key, file]),
      );
      if (attempts > 0) {
        for (const file of job.data.files) {
          if (!currentKeys.has(file.s3Key)) cleanup.set(file.s3Key, file);
        }
      }
      const files = canUpload
        ? job.data.files.filter((file) => currentKeys.has(file.s3Key))
        : [];
      if (files.length === 0 && cleanup.size === 0) continue;
      const nextData: PostUploadImageJobData = {
        ...job.data,
        files,
        ...(cleanup.size > 0 ? { cleanupFiles: [...cleanup.values()] } : {}),
        reconcileAttempts: files.length > 0 ? usedAttempts + 1 : usedAttempts,
      };
      if (files.length > 0) nextData.reconcileAttemptPending = true;
      else delete nextData.reconcileAttemptPending;
      await job.updateData(nextData);
      await job.retry();
      retried++;
    } catch (error) {
      reportFailure(job.data.postId, error);
    }
  }
  return retried;
}

/** Periodic repair passes; new repairs can be added without changing callers. */
export async function processPostReconciliation(
  deps: PostReconciliationDeps = {},
): Promise<{
  embeddingsRequeued: number;
  vectorsRestored: number;
  imageJobsRetried: number;
}> {
  let failures = 0;
  const reportFailure: ReportFailure = (postId, error) => {
    failures++;
    console.warn(`[post-reconcile] Failed repairing post #${postId}:`, error);
  };
  let embeddingsRequeued = 0;
  let vectorsRestored = 0;
  let imageJobsRetried = 0;
  try {
    embeddingsRequeued = await requeueMissingEmbeddings(
      deps.enqueueEmbedding ?? enqueuePostEmbedding,
      deps.getEmbeddingJob ?? ((jobId) => embeddingQueue.getJob(jobId)),
      reportFailure,
    );
  } catch (error) {
    failures++;
    console.warn("[post-reconcile] Missing embedding scan failed:", error);
  }
  try {
    vectorsRestored = await restoreMissingVectors(
      deps.redis ?? getVectorRedisClient(),
      reportFailure,
    );
  } catch (error) {
    failures++;
    console.warn("[post-reconcile] Missing vector scan failed:", error);
  }
  try {
    imageJobsRetried = await retryFailedImageUploads(
      deps.postImageQueue ?? postImageQueue,
      reportFailure,
    );
  } catch (error) {
    failures++;
    console.warn("[post-reconcile] Failed image upload scan failed:", error);
  }
  if (failures > 0)
    throw new Error(
      `Post reconciliation failed with ${failures} repair error(s)`,
    );
  return { embeddingsRequeued, vectorsRestored, imageJobsRetried };
}

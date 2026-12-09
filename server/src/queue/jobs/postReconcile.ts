import type { Job } from "bullmq";
import type { RowDataPacket } from "mysql2";
import dbPool from "../../utils/db";
import { getVectorRedisClient, type AppRedisClient } from "../../utils/redis";
import type { PostItemData, PostType } from "../../types/post";
import { embeddingQueue, enqueuePostEmbedding } from "../queues";
import { loadPostVectorScope, vectorScopeOf } from "../../services/postVectorScope";
import { restorePostVector, type StoredPostVector } from "../../services/vectorIndexService";

interface PostReconciliationDeps {
  enqueueEmbedding?: typeof enqueuePostEmbedding;
  getEmbeddingJob?: (jobId: string) => Promise<Pick<Job, "getState" | "finishedOn" | "remove"> | undefined>;
  redis?: Pick<AppRedisClient, "exists" | "hSet" | "del" | "sendCommand">;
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
): Promise<number> {
  let requeued = 0;
  let cursor: { createdAt: Date; id: number } | undefined;
  while (requeued < 100) {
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
    for (const post of posts) {
      const job = await getEmbeddingJob(`reconcile-embedding-${post.id}`);
      if (job) {
        const state = await job.getState();
        if (state !== "completed" && state !== "failed") continue;
        // A failed job without a finish timestamp cannot safely be treated as cooled down.
        if (state === "failed" &&
          (job.finishedOn === undefined || Date.now() - job.finishedOn < 24 * 60 * 60 * 1000)) continue;
        await job.remove();
      }
      eligible.push(post);
      if (requeued + eligible.length === 100) break;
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
        await enqueueEmbedding({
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
        }, {
          jobId: `reconcile-embedding-${post.id}`,
          backoff: { type: "exponential", delay: 60_000 },
        });
        requeued++;
      }
    }
    const last = posts[posts.length - 1];
    cursor = { createdAt: last.created_at, id: last.id };
  }
  return requeued;
}

async function restoreMissingVectors(
  redis: Pick<AppRedisClient, "exists" | "hSet" | "del" | "sendCommand">,
): Promise<number> {
  let cursor = 0;
  let restored = 0;
  while (true) {
    const [posts] = await dbPool.query<StoredPostVector[]>(
      `SELECT id, type, org_id, audience_tier, embedding FROM posts
       WHERE deleted_at IS NULL AND embedding IS NOT NULL AND id > ?
       ORDER BY id ASC LIMIT 500`,
      [cursor],
    );
    if (posts.length === 0) return restored;
    for (const post of posts) {
      if (!(await redis.exists(`post:${post.id}`)) && await restorePostVector(redis, post)) {
        restored++;
        // Tier changes and deletes commit MySQL before Redis. Re-read after creating the
        // hash so a writer that skipped the previously missing key cannot leave stale scope.
        const scope = await loadPostVectorScope(dbPool, post.id);
        if (scope === null) {
          await redis.del(`post:${post.id}`);
        } else if (scope !== vectorScopeOf({
          orgId: post.org_id === null ? null : Number(post.org_id),
          audienceTier: post.audience_tier,
        })) {
          await redis.hSet(`post:${post.id}`, { scope });
        }
      }
    }
    cursor = posts[posts.length - 1].id;
  }
}

/** Periodic repair passes; new repairs can be added without changing callers. */
export async function processPostReconciliation(
  deps: PostReconciliationDeps = {},
): Promise<{ embeddingsRequeued: number; vectorsRestored: number }> {
  const embeddingsRequeued = await requeueMissingEmbeddings(
    deps.enqueueEmbedding ?? enqueuePostEmbedding,
    deps.getEmbeddingJob ?? ((jobId) => embeddingQueue.getJob(jobId)),
  );
  const vectorsRestored = await restoreMissingVectors(deps.redis ?? getVectorRedisClient());
  return { embeddingsRequeued, vectorsRestored };
}

import type { RowDataPacket } from "mysql2";
import dbPool from "../../utils/db";
import { getVectorRedisClient, type AppRedisClient } from "../../utils/redis";
import type { PostItemData, PostType } from "../../types/post";
import { enqueuePostEmbedding } from "../queues";
import { writePostVector, type StoredPostVector } from "../../services/vectorIndexService";

interface PostReconciliationDeps {
  enqueueEmbedding?: typeof enqueuePostEmbedding;
  redis?: Pick<AppRedisClient, "exists" | "hSet">;
}

interface MissingEmbeddingRow extends RowDataPacket {
  id: number;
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
): Promise<number> {
  const [posts] = await dbPool.query<MissingEmbeddingRow[]>(
    `SELECT p.id, p.title, p.content, p.type, p.category_id, p.condition_level,
            p.tags, l.city, l.province
     FROM posts p LEFT JOIN locations l ON l.id = p.location_id
     WHERE p.deleted_at IS NULL AND p.status = 'active' AND p.embedding IS NULL
       AND p.created_at < NOW() - INTERVAL 5 MINUTE
     ORDER BY p.created_at ASC, p.id ASC LIMIT 100`,
  );
  if (posts.length === 0) return 0;

  const [items] = await dbPool.query<ItemRow[]>(
    `SELECT post_id, title, quantity FROM items WHERE post_id IN (${posts.map(() => "?").join(",")}) ORDER BY id ASC`,
    posts.map((post) => post.id),
  );
  const itemsByPost = new Map<number, PostItemData[]>();
  for (const item of items) {
    const postItems = itemsByPost.get(item.post_id) ?? [];
    postItems.push({ title: item.title, quantity: item.quantity });
    itemsByPost.set(item.post_id, postItems);
  }

  for (const post of posts) {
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
    }, { jobId: `reconcile-embedding-${post.id}` });
  }
  return posts.length;
}

async function restoreMissingVectors(
  redis: Pick<AppRedisClient, "exists" | "hSet">,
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
      if (!(await redis.exists(`post:${post.id}`)) && await writePostVector(redis, post)) {
        restored++;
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
  );
  const vectorsRestored = await restoreMissingVectors(deps.redis ?? getVectorRedisClient());
  return { embeddingsRequeued, vectorsRestored };
}

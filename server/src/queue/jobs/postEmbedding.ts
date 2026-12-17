// server/src/queue/jobs/postEmbedding.ts
// Job 型別定義 + Processor：呼叫 OpenAI 生成貼文向量並寫入 Redis & MySQL

import { createHash } from "node:crypto";
import { Job } from "bullmq";
import { RowDataPacket } from "mysql2";
import { getVectorRedisClient } from "../../utils/redis";
import dbPool from "../../utils/db";
import { generatePostText } from "../../utils/generatePostText";
import type { PostItemData, PostTextRendered } from "../../types/post";
import { fetchEmbedding } from "../../services/embeddingService";
import { scopeFromRow } from "../../services/postVectorScope";
import type { SqlExecutor } from "../../services/postVisibility";
import { withTransaction } from "../../utils/transaction";

export { fetchEmbedding } from "../../services/embeddingService";

export interface PostEmbeddingJobData {
  postId: number;
}

interface PostTextRow extends RowDataPacket, PostTextRendered {}
interface ItemRow extends RowDataPacket, PostItemData {}

async function loadPostText(
  db: SqlExecutor,
  postId: number,
): Promise<{ post: PostTextRendered; scope: string } | null> {
  const [posts] = await db.execute<PostTextRow[]>(
    `SELECT p.title, p.content, p.type, p.tags, p.org_id, p.audience_tier,
            c.name_en AS category_name,
            co.name AS condition_name, l.city, l.province
     FROM posts p
     LEFT JOIN categories c ON c.id = p.category_id AND c.status = 'active'
     LEFT JOIN conditions co ON co.level = p.condition_level AND co.status = 'active'
     LEFT JOIN locations l ON l.id = p.location_id
     WHERE p.id = ? AND p.deleted_at IS NULL`,
    [postId],
  );
  if (posts.length === 0) return null;
  const [items] = await db.execute<ItemRow[]>(
    "SELECT title, quantity FROM items WHERE post_id = ? ORDER BY id ASC",
    [postId],
  );
  return {
    post: { ...posts[0], items },
    scope: scopeFromRow(posts[0]),
  };
}

// ─── Processor ───────────────────────────────────────────────────────────────

export async function processPostEmbedding(
  job: Job<PostEmbeddingJobData>,
): Promise<void> {
  const { postId } = job.data;
  const logPrefix = `🧠 [embedding-worker] post #${postId}`;

  await job.log(`${logPrefix} start`);
  console.log(`${logPrefix} – generating embedding text...`);

  // Read committed text when the worker runs, including jobs from older producers.
  const snapshot = await loadPostText(dbPool, postId);
  if (snapshot === null) return;
  const text = generatePostText(snapshot.post);
  const textHash = createHash("sha256").update(text).digest("hex");
  await job.log(`${logPrefix} text:\n${text}`);

  // 3. 呼叫 OpenAI
  const { buffer: vectorBuffer } = await fetchEmbedding(text);
  await job.log(
    `${logPrefix} embedding received (${vectorBuffer.length} bytes)`,
  );

  // OpenAI runs without a DB lock. Lock only the short recheck/publication so an
  // edit or another worker cannot slip between validation and either write.
  await withTransaction(
    async (connection) => {
      const [locked] = await connection.execute<RowDataPacket[]>(
        "SELECT id FROM posts WHERE id = ? AND deleted_at IS NULL FOR UPDATE",
        [postId],
      );
      if (locked.length === 0) return;
      const current = await loadPostText(connection, postId);
      if (current === null) return;
      const currentHash = createHash("sha256")
        .update(generatePostText(current.post))
        .digest("hex");
      // updated_at also changes for views, likes and hot scores; only text matters.
      if (currentHash !== textHash) {
        await job.log(`${logPrefix} text changed, skipped`);
        return;
      }

      const redis = getVectorRedisClient();
      await redis.hSet(`post:${postId}`, {
        v: vectorBuffer,
        post_id: postId,
        status: current.post.type,
        scope: current.scope,
      });
      const vectorJson = JSON.stringify(
        Array.from(
          new Float32Array(
            vectorBuffer.buffer,
            vectorBuffer.byteOffset,
            vectorBuffer.byteLength / Float32Array.BYTES_PER_ELEMENT,
          ),
        ),
      );
      await connection.execute("UPDATE posts SET embedding = ? WHERE id = ?", [
        vectorJson,
        postId,
      ]);
    },
    { isolationLevel: "READ COMMITTED" },
  );

  await job.log(`${logPrefix} done ✅`);
}

import { RowDataPacket } from "mysql2";
import dbPool from "../utils/db";
import { AppRedisClient, getVectorRedisClient } from "../utils/redis";
import { backfillPostVectorScopes, scopeFromRow } from "./postVectorScope";
import type { AudienceTier } from "./postVisibility";

export const POST_VECTOR_INDEX = "idx:posts_v";

/**
 * 建立貼文 HNSW 向量索引；索引已存在時 Redis 會回傳錯誤。
 * `scope` TAG 是貼文的可見範圍（ADR 0003，見 postVectorScope.ts），公開介面的 KNN 以它預先過濾。
 */
export async function createPostVectorIndex(
  redis: Pick<AppRedisClient, "sendCommand">,
): Promise<void> {
  await redis.sendCommand([
    "FT.CREATE",
    POST_VECTOR_INDEX,
    "ON",
    "HASH",
    "PREFIX",
    "1",
    "post:",
    "SCHEMA",
    "v",
    "VECTOR",
    "HNSW",
    "6",
    "TYPE",
    "FLOAT32",
    "DIM",
    "1536",
    "DISTANCE_METRIC",
    "COSINE",
    "post_id",
    "NUMERIC",
    "status",
    "TAG",
    "scope",
    "TAG",
  ]);
}

/** 替建立 scope 之前的舊索引補上 `scope` TAG；FT.ALTER 會在背景重新掃描既有文件 */
export async function addScopeFieldToPostVectorIndex(
  redis: Pick<AppRedisClient, "sendCommand">,
): Promise<void> {
  await redis.sendCommand([
    "FT.ALTER",
    POST_VECTOR_INDEX,
    "SCHEMA",
    "ADD",
    "scope",
    "TAG",
  ]);
}

/** FT.INFO 的 attributes 是否已有某個欄位 */
export function ftInfoHasField(rawInfo: unknown, field: string): boolean {
  if (!Array.isArray(rawInfo)) return false;
  for (let i = 0; i < rawInfo.length; i += 2) {
    if (String(rawInfo[i]) !== "attributes") continue;
    const attributes = rawInfo[i + 1];
    if (!Array.isArray(attributes)) return false;
    return attributes.some((attr) => {
      if (!Array.isArray(attr)) return false;
      for (let j = 0; j < attr.length; j += 2) {
        const key = String(attr[j]);
        if (
          (key === "identifier" || key === "attribute") &&
          String(attr[j + 1]) === field
        ) {
          return true;
        }
      }
      return false;
    });
  }
  return false;
}

/**
 * 解析 FT.INFO 回傳的鍵值陣列，安全取得 num_docs 數量
 */
export function getNumDocsFromFtInfo(rawInfo: unknown): number {
  if (!Array.isArray(rawInfo)) return 0;
  for (let i = 0; i < rawInfo.length; i += 2) {
    if (String(rawInfo[i]) === "num_docs") {
      const val = Number(rawInfo[i + 1]);
      return isNaN(val) ? 0 : val;
    }
  }
  return 0;
}

export interface StoredPostVector extends RowDataPacket {
  id: number;
  type: string | null;
  org_id: number | null;
  audience_tier: AudienceTier;
  embedding: unknown;
}

function postVectorFields(row: StoredPostVector) {
  let vector: unknown = row.embedding;
  if (typeof vector === "string") {
    try {
      vector = JSON.parse(vector);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(vector) || vector.length === 0) return null;

  const buffer = Buffer.alloc(vector.length * 4);
  for (let idx = 0; idx < vector.length; idx++) {
    buffer.writeFloatLE(vector[idx], idx * 4);
  }
  return {
    v: buffer,
    post_id: row.id,
    status: row.type || "active",
    scope: scopeFromRow(row),
  };
}

/** Write the stored embedding and its search metadata; malformed embeddings are skipped. */
async function writePostVector(
  redis: Pick<AppRedisClient, "hSet">,
  row: StoredPostVector,
): Promise<boolean> {
  const fields = postVectorFields(row);
  if (!fields) return false;
  await redis.hSet(`post:${row.id}`, fields);
  return true;
}

const RESTORE_POST_VECTOR = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('HSET', KEYS[1], unpack(ARGV))
return 1
`;

/** Restore a missing hash atomically, preserving any newer embedding writer's hash. */
export async function restorePostVector(
  redis: Pick<AppRedisClient, "sendCommand">,
  row: StoredPostVector,
): Promise<boolean> {
  const fields = postVectorFields(row);
  if (!fields) return false;
  const args = Object.entries(fields).flatMap(([key, value]) => [
    key,
    Buffer.isBuffer(value) ? value : String(value),
  ]);
  return (
    Number(
      await redis.sendCommand([
        "EVAL",
        RESTORE_POST_VECTOR,
        "1",
        `post:${row.id}`,
        ...args,
      ]),
    ) === 1
  );
}

const REMOVE_RESTORED_POST_VECTOR = `
for i = 1, #ARGV, 2 do
  if redis.call('HGET', KEYS[1], ARGV[i]) ~= ARGV[i + 1] then return 0 end
end
return redis.call('DEL', KEYS[1])
`;

/** Undo our failed publication without removing a concurrently replaced vector. */
export async function removeRestoredPostVector(
  redis: Pick<AppRedisClient, "sendCommand">,
  row: StoredPostVector,
): Promise<void> {
  const fields = postVectorFields(row);
  if (!fields) return;
  const args = Object.entries(fields).flatMap(([key, value]) => [
    key,
    Buffer.isBuffer(value) ? value : String(value),
  ]);
  await redis.sendCommand([
    "EVAL",
    REMOVE_RESTORED_POST_VECTOR,
    "1",
    `post:${row.id}`,
    ...args,
  ]);
}

/**
 * 從 MySQL posts 資料表批次讀取既有的向量 (Float32 array) 並同步灌入 Redis 向量實例
 * 適用於冷啟動、開機自檢或運維手動同步
 */
export async function syncVectorsFromMySQL(): Promise<number> {
  const redis = getVectorRedisClient();
  let rows: StoredPostVector[] = [];

  try {
    const [dbRows] = await dbPool.query<StoredPostVector[]>(
      `SELECT id, type, org_id, audience_tier, embedding
       FROM posts 
       WHERE embedding IS NOT NULL 
         AND deleted_at IS NULL 
       ORDER BY id ASC`,
    );
    rows = dbRows;
  } catch (dbErr) {
    console.warn("⚠️ Failed to query posts embeddings from MySQL:", dbErr);
    return 0;
  }

  if (!rows || rows.length === 0) {
    console.log("ℹ️ No post embeddings found in MySQL to sync.");
    return 0;
  }

  console.log(
    `📦 Found ${rows.length} post embedding(s) in MySQL. Syncing to Redis vector index...`,
  );

  let synced = 0;
  const BATCH_SIZE = 50;

  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    await Promise.all(
      chunk.map(async (row) => {
        try {
          if (await writePostVector(redis, row)) synced++;
        } catch (itemErr) {
          console.warn(
            `⚠️ Failed to sync vector for post #${row.id}:`,
            itemErr,
          );
        }
      }),
    );
  }

  console.log(
    `✅ Successfully synced ${synced} vector document(s) to Redis (idx:posts_v).`,
  );
  return synced;
}

/**
 * 開機自檢：當 Redis 向量索引為空 (num_docs = 0) 時，自動觸發 MySQL 向量回填
 * 使用分散式鎖避免多 instance 重複執行
 */
export async function autoSyncVectorsIfEmpty(): Promise<number> {
  const redis = getVectorRedisClient();
  try {
    const lockAcquired = await redis.set("lock:vector_boot_sync", "1", {
      NX: true,
      EX: 120,
    });

    if (!lockAcquired) {
      console.log(
        "ℹ️ Vector sync is already in progress by another instance, skipping.",
      );
      return 0;
    }

    try {
      console.log(
        "🔍 Redis vector index is empty. Performing boot-time self-check & restoring embeddings from MySQL...",
      );
      return await syncVectorsFromMySQL();
    } finally {
      try {
        await redis.del("lock:vector_boot_sync");
      } catch {
        // ignore unlock error
      }
    }
  } catch (err) {
    console.warn("⚠️ Error during autoSyncVectorsIfEmpty:", err);
    return 0;
  }
}

/**
 * 確保 Redis Vector Index (idx:posts_v) 存在。
 * 若不存在則自動建立 HNSW 向量索引；舊索引缺 scope TAG 時以 FT.ALTER 補上並回填。
 * 若索引已就緒但內容為空 (num_docs = 0)，自動從 MySQL 回填現有向量。
 */
export async function ensureVectorIndexExists(): Promise<void> {
  const redis = getVectorRedisClient();
  let indexReady = false;

  try {
    // 檢查索引是否存在
    const info = await redis.sendCommand(["FT.INFO", "idx:posts_v"]);
    console.log("✅ Redis Vector Index (idx:posts_v) is ready.");
    indexReady = true;

    if (!ftInfoHasField(info, "scope")) {
      //* 舊索引沒有 scope：補欄位，否則 `@scope:{public}` 預先過濾會選不到任何貼文
      console.log(
        "⚙️  Adding scope TAG to Redis Vector Index (idx:posts_v)...",
      );
      await addScopeFieldToPostVectorIndex(redis);
    }

    const numDocs = getNumDocsFromFtInfo(info);
    if (numDocs === 0) {
      await autoSyncVectorsIfEmpty();
    } else {
      //* 每次開機都回填（冪等）：只在「補欄位」那次回填的話，那次失敗或中斷後就永遠不會再補，
      //* 缺 scope 的貼文從公開 KNN 消失，Feed 只剩後來才寫入 scope 的那幾篇
      const { updated } = await backfillPostVectorScopes(dbPool, redis);
      console.log(`✅ Backfilled scope on ${updated} vector document(s).`);
    }
  } catch (err: unknown) {
    const error = err as Error;
    const errorMsg = (error?.message || String(err)).toLowerCase();
    if (
      errorMsg.includes("unknown index name") ||
      errorMsg.includes("not found")
    ) {
      console.log("⚙️  Creating Redis Vector Index (idx:posts_v)...");
      try {
        await createPostVectorIndex(redis);
        console.log(
          "🚀 Redis Vector Index (idx:posts_v) created successfully!",
        );
        indexReady = true;
      } catch (createErr) {
        console.error("❌ Failed to create Redis vector index:", createErr);
      }

      if (indexReady) {
        await autoSyncVectorsIfEmpty();
      }
    } else {
      console.error("⚠️  Error checking Redis vector index:", err);
    }
  }
}

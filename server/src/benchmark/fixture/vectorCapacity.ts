// server/src/benchmark/fixture/vectorCapacity.ts
// Fixture 會把每篇貼文與使用者向量寫進 vector Redis。若資料集超過 maxmemory，
// noeviction 會讓寫入失敗、向量缺漏，而語意 Feed 會靜默退回 fallback —— 結果看起來仍是成功的。
// 因此載入前先以資料集筆數推估需求，超過上限就直接讓 run 失敗。

import { BenchmarkSafetyError } from "../errors";
import { EMBEDDING_DIMENSIONS } from "./embeddings";

/** FLOAT32，與 createPostVectorIndex 的 TYPE 相同 */
export const BYTES_PER_DIMENSION = 4;
export const VECTOR_BYTES = EMBEDDING_DIMENSIONS * BYTES_PER_DIMENSION;

/** hash key、post_id / status（或 user_id / updated_at）欄位與 Redis 物件負擔 */
export const HASH_DOC_OVERHEAD_BYTES = 256;
/** HNSW 圖的連結（預設 M=16）與 post_id NUMERIC、status / scope TAG 索引項目 */
export const HNSW_DOC_OVERHEAD_BYTES = 512;

/** 可用於資料本身的比例；其餘留給碎片化、索引建構期間的暫時配置與 RDB fork */
export const VECTOR_MEMORY_USABLE_FRACTION = 0.8;

export interface VectorCapacityCounts {
  /** 進入 idx:posts_v 索引的貼文向量數 */
  redisPostVectors: number;
  /** user:{id}:vector hash 數（不進索引） */
  userInterestVectors: number;
}

/**
 * 推估資料集在 vector Redis 佔用的位元組。
 * 貼文向量算兩份：hash 裡的原始 blob，以及 HNSW 圖自己保留的副本；
 * 使用者向量只有 hash，沒有索引。
 */
export function estimateVectorMemoryBytes(
  counts: VectorCapacityCounts,
): number {
  const perPost =
    VECTOR_BYTES * 2 + HASH_DOC_OVERHEAD_BYTES + HNSW_DOC_OVERHEAD_BYTES;
  const perUser = VECTOR_BYTES + HASH_DOC_OVERHEAD_BYTES;
  return (
    counts.redisPostVectors * perPost + counts.userInterestVectors * perUser
  );
}

function formatMb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export interface VectorCapacityRedis {
  /** RESP2 回傳物件、RESP3 回傳 Map，兩者都要能讀 */
  configGet(
    parameters: string[],
  ): Promise<Record<string, string> | Map<string, string>>;
}

function readConfigValue(
  reply: Record<string, string> | Map<string, string>,
  name: string,
): string | undefined {
  return reply instanceof Map ? reply.get(name) : reply[name];
}

/**
 * 載入 fixture 前確認 vector Redis 的 maxmemory 容得下整個資料集。
 * fixture 會先清空該實例，所以只比對推估需求與上限，不計入目前用量。
 * maxmemory 為 0（無上限）時通過；讀不到上限時拒絕執行，因為無法證明容量足夠。
 */
export async function assertVectorCapacity(
  vectorRedis: VectorCapacityRedis,
  counts: VectorCapacityCounts,
): Promise<void> {
  let maxmemory: string | undefined;
  try {
    maxmemory = readConfigValue(
      await vectorRedis.configGet(["maxmemory"]),
      "maxmemory",
    );
  } catch {
    throw new BenchmarkSafetyError(
      "Unable to read the vector Redis maxmemory; refusing to load a fixture whose vectors may not fit",
    );
  }

  const ceiling = Number(maxmemory);
  if (maxmemory === undefined || !Number.isFinite(ceiling) || ceiling < 0) {
    throw new BenchmarkSafetyError(
      `Vector Redis reported an unusable maxmemory (${maxmemory ?? "missing"}); refusing to load a fixture whose vectors may not fit`,
    );
  }
  if (ceiling === 0) return;

  const required = estimateVectorMemoryBytes(counts);
  const usable = ceiling * VECTOR_MEMORY_USABLE_FRACTION;
  if (required > usable) {
    throw new BenchmarkSafetyError(
      `Vector Redis maxmemory is ${formatMb(ceiling)} (${formatMb(usable)} usable after ${Math.round((1 - VECTOR_MEMORY_USABLE_FRACTION) * 100)}% headroom), ` +
        `but this fixture needs about ${formatMb(required)} for ${counts.redisPostVectors.toLocaleString("en-US")} post vectors ` +
        `and ${counts.userInterestVectors.toLocaleString("en-US")} user vectors. ` +
        "Raise the redis-vector maxmemory in docker-compose.benchmark.yml (see docs/benchmark-runner.md) or load a smaller fixture.",
    );
  }
}

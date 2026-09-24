// server/src/benchmark/environmentFile.ts
// 選擇 benchmark 要載入的環境檔：預設是本機容器的 benchmark.env，
// AWS S1 這類 runner / API / worker / MySQL / Redis 分散在不同機器的拓撲改以 BENCHMARK_ENV_FILE 指定。

import { existsSync } from "fs";
import { relative, resolve } from "path";
import { BenchmarkSafetyError } from "./errors";

export const BENCHMARK_ENV_FILE_VARIABLE = "BENCHMARK_ENV_FILE";
export const DEFAULT_BENCHMARK_ENV_FILE = "benchmark.env";

/** npm script 的工作目錄，也是環境檔相對路徑的基準（ts-node 下為 src/、編譯後為 dist/） */
const SERVER_ROOT = resolve(__dirname, "../..");

export interface BenchmarkEnvironmentFile {
  path: string;
  /** 記錄進 artifact 的名稱：位於 server/ 內時用相對路徑，否則用絕對路徑 */
  label: string;
}

/**
 * 解析並驗證本次執行使用的環境檔。任何 profile 載入資料、產生負載或寫出 artifact 前都必須先通過。
 */
export function resolveBenchmarkEnvironmentFile(
  environment: NodeJS.ProcessEnv = process.env,
): BenchmarkEnvironmentFile {
  // 空值視同未設定，與 npm script 的 ${BENCHMARK_ENV_FILE:-benchmark.env} 一致
  const selected = environment[BENCHMARK_ENV_FILE_VARIABLE]?.trim();

  const path = resolve(SERVER_ROOT, selected || DEFAULT_BENCHMARK_ENV_FILE);
  if (!existsSync(path)) {
    throw new BenchmarkSafetyError(
      `Benchmark environment file not found: ${path}`,
    );
  }

  const relativePath = relative(SERVER_ROOT, path);
  return {
    path,
    label: relativePath.startsWith("..") ? path : relativePath,
  };
}

// server/src/benchmark/environmentFile.ts
// 選擇 benchmark 要載入的環境檔：預設是本機容器的 benchmark.env，
// AWS S1 這類 runner / API / worker / MySQL / Redis 分散在不同機器的拓撲改以 BENCHMARK_ENV_FILE 指定。

import dotenv from "dotenv";
import { existsSync, readFileSync } from "fs";
import { relative, resolve } from "path";
import { BenchmarkSafetyError } from "./errors";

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
  env: NodeJS.ProcessEnv = process.env,
): BenchmarkEnvironmentFile {
  // 只有空字串視同未設定，與 npm script 的 ${BENCHMARK_ENV_FILE:-benchmark.env} 一致；
  // 只含空白的值不修剪，會被當成不存在的檔案而拒絕，與 script 的 test -f 相同
  const selected = env.BENCHMARK_ENV_FILE;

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

/**
 * 以 npm script 相同的方式（dotenv -o）組出本次執行的變數：選到的環境檔覆蓋 shell，
 * 檔案沒列出的變數（例如 AWS 版刻意省略的 DB_USER / DB_PASSWORD）沿用 shell 的值。
 * 供不經 npm script 啟動的程式（例如 fixture 整合測試）使用。
 */
export function loadBenchmarkEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const file = dotenv.parse(
    readFileSync(resolveBenchmarkEnvironmentFile(env).path),
  );
  return { ...env, ...file };
}

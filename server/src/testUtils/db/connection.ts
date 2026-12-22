//* test:db 連的 MySQL。預設是 dev compose 的 mysql-test（scripts/ensure-test-db.sh 啟動，127.0.0.1:3308）；
//* CI 用 service container，以 TEST_DB_* 覆寫。測試只碰 TEST_DB_DATABASE 這個庫，每次執行重建
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";

const CHECKOUT = path.resolve(__dirname, "../../../..");

//* 每個 checkout 用自己的庫：globalSetup 每次都 DROP 再重建，所有 worktree 又共用同一個 mysql-test，
//* 平行跑（contribute 的 implementer subagent，ADR 0013）時會互相砍掉對方的庫。
//* 主 checkout 的 .git 是目錄，維持 megaweave_test；linked worktree 的 .git 是檔案，名稱帶路徑的雜湊
export function defaultTestDatabase(checkout: string): string {
  let linkedWorktree = false;
  try {
    linkedWorktree = statSync(path.join(checkout, ".git")).isFile();
  } catch {
    // No .git (an exported tree): treat it as the main checkout
  }
  if (!linkedWorktree) return "megaweave_test";
  const id = createHash("sha256").update(checkout).digest("hex").slice(0, 10);
  return `megaweave_wt_${id}_test`;
}

export const testDb = {
  host: process.env.TEST_DB_HOST ?? "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 3308),
  user: process.env.TEST_DB_USER ?? "root",
  password: process.env.TEST_DB_PASSWORD ?? "megaweave-root",
  database: process.env.TEST_DB_DATABASE ?? defaultTestDatabase(CHECKOUT),
};

//* 每個 test:db 測試前清空資料表（保留 reference-data.sql 的參考資料），測試彼此不共用資料
import { readFileSync } from "node:fs";
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import dbPool, { closeDatabase } from "../../utils/db";

const REFERENCE_TABLES = new Set(
  [
    ...readFileSync(
      path.resolve(__dirname, "../../../db/reference-data.sql"),
      "utf8",
    ).matchAll(/INSERT INTO `(\w+)`/g),
  ].map((m) => m[1]),
);

//* 一次查出哪些資料表有資料：TRUNCATE 是 DDL，每張都要 fsync，全部清一遍佔掉 test:db 大半時間
//* 空的表不清，AUTO_INCREMENT 也就不會歸零：測試不要假設特定的 id，用 insertId 或 fixture 回傳的 id
let dirtyTablesSql: string | null = null;

export async function resetDb(): Promise<void> {
  if (!dirtyTablesSql) {
    const [rows] = await dbPool.query<RowDataPacket[]>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'",
    );
    dirtyTablesSql = rows
      .map((r) => r.name as string)
      .filter((name) => !REFERENCE_TABLES.has(name))
      .map(
        (name) =>
          `SELECT '${name}' AS name FROM DUAL WHERE EXISTS (SELECT 1 FROM \`${name}\`)`,
      )
      .join(" UNION ALL ");
  }
  const connection = await dbPool.getConnection();
  try {
    const [dirty] = await connection.query<RowDataPacket[]>(dirtyTablesSql);
    if (dirty.length === 0) return;
    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    for (const { name } of dirty)
      await connection.query(`TRUNCATE TABLE \`${name}\``);
    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
  } finally {
    connection.release();
  }
}

export { closeDatabase };

import { readFileSync } from "node:fs";
import path from "node:path";

const MIGRATIONS_DIR = path.resolve(__dirname, "../../../db/migrations");

/** The data change of a migration: from its first UPDATE to the end of its up section, so a
 * DB test can run it on seeded rows after schema.sql has already built the tables. */
export function migrationUpdateSql(fileName: string): string {
  const migration = readFileSync(path.join(MIGRATIONS_DIR, fileName), "utf8");
  const sql = /^UPDATE [\s\S]*?(?=^-- migrate:down)/m.exec(migration)?.[0];
  if (!sql) throw new Error(`${fileName} has no UPDATE in its up section`);
  return sql.trim();
}

import type { RowDataPacket } from "mysql2/promise";
import dbPool from "../../utils/db";

/** Resolves once `count` queries wait for a row lock (`FOR UPDATE`); fails when they never do. */
export async function rowLockAwaited(count = 1): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const [waiting] = await dbPool.query<RowDataPacket[]>(
      `SELECT id FROM information_schema.processlist
       WHERE info LIKE '%FOR UPDATE%' AND id <> CONNECTION_ID()`,
    );
    if (waiting.length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Fewer than ${count} queries waited for a row lock`);
}

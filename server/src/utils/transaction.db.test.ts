import type { RowDataPacket } from "mysql2";
import dbPool from "./db";
import { withTransaction } from "./transaction";
import { closeDatabase, resetDb } from "../testUtils/db/reset";
import { createUser } from "../testUtils/db/fixtures";

beforeEach(resetDb);
afterAll(closeDatabase);

it("reads newly committed data with READ COMMITTED without changing the next transaction's isolation", async () => {
  const user = await createUser("original");
  const observed = await withTransaction(
    async (connection) => {
      const [[before]] = await connection.query<RowDataPacket[]>(
        "SELECT username FROM users WHERE id = ?",
        [user.id],
      );
      await dbPool.execute("UPDATE users SET username = ? WHERE id = ?", [
        "committed",
        user.id,
      ]);
      const [[after]] = await connection.query<RowDataPacket[]>(
        "SELECT username FROM users WHERE id = ?",
        [user.id],
      );
      return [before.username, after.username];
    },
    { isolationLevel: "READ COMMITTED" },
  );

  expect(observed).toEqual(["original", "committed"]);

  const next = await withTransaction(async (connection) => {
    const [[before]] = await connection.query<RowDataPacket[]>(
      "SELECT username FROM users WHERE id = ?",
      [user.id],
    );
    await dbPool.execute("UPDATE users SET username = ? WHERE id = ?", [
      "later",
      user.id,
    ]);
    const [[after]] = await connection.query<RowDataPacket[]>(
      "SELECT username FROM users WHERE id = ?",
      [user.id],
    );
    return [before.username, after.username];
  });

  expect(next).toEqual(["committed", "committed"]);
});

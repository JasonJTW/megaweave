import mysql from "mysql2/promise";
import type { RowDataPacket } from "mysql2/promise";
import dbPool from "./db";
import { postService } from "../services/postService";
import { testDb } from "../testUtils/db/connection";
import { closeDatabase, resetDb } from "../testUtils/db/reset";
import { createPost, createUser } from "../testUtils/db/fixtures";

jest.mock("../queue/queues", () => ({
  enqueuePostUploadImages: jest.fn().mockResolvedValue(undefined),
  enqueuePostEmbedding: jest.fn().mockResolvedValue(undefined),
  enqueuePostDeleteImages: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("./redis");

// The production MySQL's time zone is configured outside the repo: simulate a
// server running at +08:00 and check the pool still works in UTC.
// Worktrees share the dev MySQL, so the global change is held under a named lock
// (concurrent runs take turns) and always restored to +00:00, the zone every
// MySQL in this repo starts with (docker-compose files, CI), never to a value read
// while another run may hold +08:00.
const TIME_ZONE_LOCK = "megaweave-tz-test";
const REPO_TIME_ZONE = "+00:00";

describe("pool on a MySQL server whose global time zone is +08:00", () => {
  let admin: mysql.Connection | undefined;
  // Only the run holding the lock may touch the global time zone
  let holdsLock = false;

  beforeAll(async () => {
    admin = await mysql.createConnection({
      host: testDb.host,
      port: testDb.port,
      user: testDb.user,
      password: testDb.password,
    });
    // Released when this session ends, so a crashed run never holds it
    const [locked] = await admin.query<RowDataPacket[]>(
      "SELECT GET_LOCK(?, 120) AS acquired",
      [TIME_ZONE_LOCK],
    );
    if (locked[0].acquired !== 1) {
      throw new Error(`Timed out waiting for the ${TIME_ZONE_LOCK} lock`);
    }
    holdsLock = true;
    await admin.query("SET GLOBAL time_zone = '+08:00'");
    // Drop connections opened before the change: the next query opens new ones.
    await closeDatabase();
  }, 150_000); // Covers the GET_LOCK wait while another worktree's run holds it

  afterAll(async () => {
    try {
      if (holdsLock) {
        await admin!.query("SET GLOBAL time_zone = ?", [REPO_TIME_ZONE]);
        await admin!.query("SELECT RELEASE_LOCK(?)", [TIME_ZONE_LOCK]);
      }
    } finally {
      // Ending the session also releases a lock still held
      await admin?.end();
      await closeDatabase();
    }
  });

  beforeEach(resetDb);

  it("gives every new pool connection a UTC session time zone", async () => {
    const [rows] = await dbPool.query<RowDataPacket[]>(
      "SELECT @@session.time_zone AS tz",
    );
    expect(rows[0].tz).toBe("+00:00");
  });

  it("lists a post expiring in one hour as not expired", async () => {
    const author = await createUser("author");
    const noExpiry = await createPost(author);
    const expiresSoon = await createPost(author);
    await dbPool.execute("UPDATE posts SET expires_at = ? WHERE id = ?", [
      new Date(Date.now() + 60 * 60 * 1000),
      expiresSoon.id,
    ]);

    const { posts } = await postService.listPosts({});

    // Expired posts sort last; a live one keeps the newest-first order.
    expect(posts.map((p) => p.id)).toEqual([expiresSoon.id, noExpiry.id]);
  });
});

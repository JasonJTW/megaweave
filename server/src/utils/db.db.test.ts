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
describe("pool on a MySQL server whose global time zone is +08:00", () => {
  let admin: mysql.Connection;
  let originalTimeZone: string;

  beforeAll(async () => {
    admin = await mysql.createConnection({
      host: testDb.host,
      port: testDb.port,
      user: testDb.user,
      password: testDb.password,
    });
    const [rows] = await admin.query<RowDataPacket[]>(
      "SELECT @@global.time_zone AS tz",
    );
    originalTimeZone = rows[0].tz as string;
    await admin.query("SET GLOBAL time_zone = '+08:00'");
    // Drop connections opened before the change: the next query opens new ones.
    await closeDatabase();
  });

  afterAll(async () => {
    await admin.query("SET GLOBAL time_zone = ?", [originalTimeZone]);
    await admin.end();
    await closeDatabase();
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

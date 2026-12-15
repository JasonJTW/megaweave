/**
 * updateUserStats 對真的 MySQL：給出與收到的數量來自 weave_items（weaves 沒有 quantity 欄位，#231）
 */
import express from "express";
import type { RowDataPacket } from "mysql2/promise";
import { request } from "../testUtils/testApi";
import statsRouter from "../stats";
import dbPool from "./db";
import { errorMiddleware } from "./errorHandler";
import { closeDatabase, resetDb } from "../testUtils/db/reset";
import {
  createPost,
  createUser,
  type TestPost,
  type TestUser,
} from "../testUtils/db/fixtures";
import { updateUserStats } from "./updateUserStats";

jest.mock("../queue/queues", () => ({}));

let viewer: TestUser;
jest.mock("../middleware/auth", () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = {
      userId: viewer.id,
      public_id: viewer.publicId,
      role: "user",
      username: viewer.name,
    };
    next();
  },
}));

beforeEach(resetDb);
afterAll(closeDatabase);

async function seedWeave(
  post: TestPost,
  giver: TestUser,
  receiver: TestUser,
  status: "approved" | "completed",
  quantities: number[],
): Promise<void> {
  const [result] = await dbPool.execute<import("mysql2").ResultSetHeader>(
    "INSERT INTO weaves (post_id, giver_id, receiver_id, status) VALUES (?, ?, ?, ?)",
    [post.id, giver.id, receiver.id, status],
  );
  for (const [i, quantity] of quantities.entries()) {
    await dbPool.execute(
      "INSERT INTO weave_items (weave_id, item_id, quantity) VALUES (?, ?, ?)",
      [result.insertId, post.itemIds[i], quantity],
    );
  }
}

async function storedStats(user: TestUser) {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT weave_as_giver, weave_as_receiver, total_quantity_given, total_quantity_received FROM user_stats WHERE user_id = ?",
    [user.id],
  );
  return rows[0];
}

/** A completed Weave of two items (quantities 2 and 3), plus an approved one that must not count */
async function seedGive(): Promise<{ giver: TestUser; receiver: TestUser }> {
  const giver = await createUser("giver");
  const receiver = await createUser("receiver");
  const items = [
    { title: "Chair", quantity: 4 },
    { title: "Desk", quantity: 4 },
  ];
  await seedWeave(
    await createPost(giver, { items }),
    giver,
    receiver,
    "completed",
    [2, 3],
  );
  await seedWeave(
    await createPost(giver, { items }),
    giver,
    receiver,
    "approved",
    [1, 1],
  );
  return { giver, receiver };
}

describe("updateUserStats", () => {
  it("sums the items of completed Weaves for the giver and the receiver", async () => {
    const { giver, receiver } = await seedGive();

    const given = await updateUserStats(String(giver.id));
    const received = await updateUserStats(String(receiver.id));

    expect(given).toMatchObject({
      success: true,
      stats: { weaveAsGiver: 1, totalQuantityGiven: 5 },
    });
    expect(received).toMatchObject({
      success: true,
      stats: { weaveAsReceiver: 1, totalQuantityReceived: 5 },
    });
    expect(await storedStats(giver)).toMatchObject({
      weave_as_giver: 1,
      total_quantity_given: 5,
    });
    expect(await storedStats(receiver)).toMatchObject({
      weave_as_receiver: 1,
      total_quantity_received: 5,
    });
  });
});

describe("POST /api/user/stats/refresh", () => {
  it("recalculates the viewer's stats", async () => {
    const { giver } = await seedGive();
    viewer = giver;
    const app = express();
    app.use("/api/user/stats", statsRouter);
    app.use(errorMiddleware);

    const res = await request(app).post("/api/user/stats/refresh");

    expect(res.status).toBe(200);
    expect(res.body.stats).toMatchObject({
      weaveAsGiver: 1,
      totalQuantityGiven: 5,
    });
  });
});

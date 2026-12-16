import express from "express";
import type { ResultSetHeader } from "mysql2";
import commentsRouter from "./comments";
import dbPool from "./utils/db";
import { errorMiddleware } from "./utils/errorHandler";
import { request } from "./testUtils/testApi";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import { createPost, createUser } from "./testUtils/db/fixtures";

let mockSessionUserId: number;
jest.mock("./middleware/auth", () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { userId: mockSessionUserId, role: "user" };
    next();
  },
}));
jest.mock("./queue/queues", () => ({
  enqueueUserVectorUpdate: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("./utils/redis");

const poolLimits = [
  "DB_CONNECTION_LIMIT",
  "API_DB_CONNECTION_LIMIT",
  "WORKER_DB_CONNECTION_LIMIT",
] as const;
const originalLimits = poolLimits.map((name) => process.env[name]);

beforeAll(() => {
  for (const name of poolLimits) process.env[name] = "1";
});
beforeEach(resetDb);
afterAll(async () => {
  await closeDatabase();
  poolLimits.forEach((name, index) => {
    if (originalLimits[index] === undefined) delete process.env[name];
    else process.env[name] = originalLimits[index];
  });
});

it("replies to another user's comment and notifies them within 5 seconds with one connection", async () => {
  const author = await createUser("author");
  const commenter = await createUser("commenter");
  const post = await createPost(author);
  const [parent] = await dbPool.execute<ResultSetHeader>(
    "INSERT INTO comments (post_id, user_id, content) VALUES (?, ?, ?)",
    [post.id, commenter.id, "Is the chair available?"],
  );
  await dbPool.execute("UPDATE comments SET root_id = id WHERE id = ?", [
    parent.insertId,
  ]);
  mockSessionUserId = author.id;
  const emit = jest.fn();
  const app = express();
  app.use(express.json());
  app.set("io", { to: () => ({ emit }) });
  app.use("/api/comments", commentsRouter);
  app.use(errorMiddleware);

  const response = await request(app)
    .post("/api/comments")
    .send({ post_id: post.id, parent_id: parent.insertId, content: "Yes!" })
    .timeout({ deadline: 5000 });

  expect(response.status).toBe(201);
  expect(response.body.comment).toMatchObject({
    content: "Yes!",
    parent_id: parent.insertId,
    root_id: parent.insertId,
    depth: 1,
  });
  expect(emit).toHaveBeenCalledWith(
    "new_notification",
    expect.objectContaining({
      recipient_id: commenter.id,
      type: "COMMENT_REPLY",
      link: `/item/${post.publicId}#comment-${response.body.comment.id}`,
    }),
  );
}, 10000);

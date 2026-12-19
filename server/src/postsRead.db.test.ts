import express from "express";
import { request } from "./testUtils/testApi";
import postsRouter from "./posts";
import statsRouter from "./stats";
import dbPool from "./utils/db";
import { fetchEmbedding } from "./services/embeddingService";
import { getUserFromRequest } from "./session";
import { errorMiddleware } from "./utils/errorHandler";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import { createPost, createUser, type TestUser } from "./testUtils/db/fixtures";

jest.mock("./session", () =>
  jest.requireActual("./testUtils/mockSessionModule").mockSessionModule(),
);
jest.mock("./queue/queues", () => ({}));
jest.mock("./services/embeddingService");
jest.mock("./utils/redis", () => ({
  getCacheRedisClient: () => ({ set: jest.fn().mockResolvedValue(null) }),
  getVectorRedisClient: () => ({
    hSet: jest.fn().mockResolvedValue(undefined),
  }),
}));

beforeEach(async () => {
  await resetDb();
  jest.mocked(getUserFromRequest).mockResolvedValue(null);
});
afterAll(closeDatabase);

function signIn(user: TestUser, role: "user" | "admin" = "user") {
  jest.mocked(getUserFromRequest).mockResolvedValue({
    userId: user.id,
    public_id: user.publicId,
    username: user.name,
    email: `${user.name}@test.local`,
    role,
    joined_at: new Date("2026-01-01T00:00:00Z"),
  });
}

function makeApp() {
  const app = express();
  app.use("/api/posts", postsRouter);
  app.use("/api/user/stats", statsRouter);
  app.use(errorMiddleware);
  return app;
}

it("does not serialize the embedding or author's email in anonymous post details", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  const email = "private-author@test.local";
  await dbPool.execute("UPDATE users SET email = ? WHERE id = ?", [
    email,
    author.id,
  ]);
  await dbPool.execute("UPDATE posts SET embedding = ? WHERE id = ?", [
    JSON.stringify([0.1, 0.2, 0.3]),
    post.id,
  ]);

  const res = await request(makeApp()).get(`/api/posts/${post.publicId}`);

  expect(res.status).toBe(200);
  expect(res.body.post).toMatchObject({
    public_id: post.publicId,
    title: "share post",
    username: author.name,
  });
  expect(JSON.stringify(res.body)).not.toContain('"embedding"');
  expect(JSON.stringify(res.body)).not.toContain(email);
  expect(res.body.post).not.toHaveProperty("deleted_at");
});

it("keeps embeddings and deletion markers out of the viewer's stats posts", async () => {
  const viewer = await createUser("author");
  signIn(viewer);
  const post = await createPost(viewer);
  await dbPool.execute(
    "UPDATE posts SET embedding = ?, hot_score = 42.5 WHERE id = ?",
    [JSON.stringify([0.1, 0.2, 0.3]), post.id],
  );

  const res = await request(makeApp()).get("/api/user/stats");

  expect(res.status).toBe(200);
  expect(res.body.posts).toHaveLength(1);
  expect(res.body.posts[0]).toMatchObject({
    public_id: post.publicId,
    title: "share post",
    hot_score: 42.5,
  });
  expect(res.body.posts[0]).not.toHaveProperty("embedding");
  expect(res.body.posts[0]).not.toHaveProperty("deleted_at");
});

it("keeps the admin embedding metadata while omitting the stored vector from its post", async () => {
  const viewer = await createUser("admin", { role: "admin" });
  signIn(viewer, "admin");
  const post = await createPost(viewer);
  await dbPool.execute("UPDATE posts SET embedding = ? WHERE id = ?", [
    JSON.stringify([0.1, 0.2, 0.3]),
    post.id,
  ]);
  const vector = [0.125, 0.25, 0.5];
  jest.mocked(fetchEmbedding).mockResolvedValueOnce({
    buffer: Buffer.from(new Float32Array(vector).buffer),
    vector,
    dimensions: 3,
    byteLength: 12,
  });

  const res = await request(makeApp()).post(`/api/posts/${post.id}/embedding`);

  expect(res.status).toBe(200);
  expect(res.body.embedding).toMatchObject({
    dimensions: 3,
    byteLength: 12,
    vectorSample: vector,
    vectorLength: 3,
  });
  expect(res.body.post).toMatchObject({
    public_id: post.publicId,
    title: "share post",
  });
  expect(res.body.post).not.toHaveProperty("embedding");
  expect(res.body.post).not.toHaveProperty("deleted_at");
  expect(res.body.post).not.toHaveProperty("email");
});

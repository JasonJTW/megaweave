import dbPool from "../utils/db";
import { postService } from "./postService";
import { closeDatabase, resetDb } from "../testUtils/db/reset";
import { createPost, createUser } from "../testUtils/db/fixtures";

jest.mock("../queue/queues", () => ({
  enqueuePostUploadImages: jest.fn().mockResolvedValue(undefined),
  enqueuePostEmbedding: jest.fn().mockResolvedValue(undefined),
  enqueuePostDeleteImages: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../utils/redis");

beforeEach(resetDb);
afterAll(closeDatabase);

it("returns public post details without the embedding, deletion marker or author's email", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  await dbPool.execute("UPDATE posts SET embedding = ?, hot_score = 42.5, content = ? WHERE id = ?", [
    JSON.stringify([0.1, 0.2, 0.3]), "Ready to share", post.id,
  ]);
  await dbPool.execute("INSERT INTO images (post_id, s3_key) VALUES (?, ?)", [post.id, "posts/chair.webp"]);

  const detail = await postService.getPostByPublicId(post.publicId);

  expect(detail).toMatchObject({
    title: "share post", content: "Ready to share", hot_score: 42.5,
    user_id: author.id, author_user_id: author.id, username: author.name,
    items: [expect.objectContaining({ title: "Chair", quantity: 1 })],
    images: [expect.objectContaining({ s3_key: "posts/chair.webp" })],
  });
  expect(detail).not.toHaveProperty("embedding");
  expect(detail).not.toHaveProperty("deleted_at");
  expect(detail).not.toHaveProperty("email");
});

it("keeps internal post columns out of lists, viewed history and numeric-id details", async () => {
  const author = await createUser("author");
  const viewer = await createUser("viewer");
  const post = await createPost(author);
  await dbPool.execute("UPDATE posts SET embedding = ?, hot_score = 42.5 WHERE id = ?", [
    JSON.stringify([0.1, 0.2, 0.3]), post.id,
  ]);
  await dbPool.execute("INSERT INTO post_views (user_id, post_id, viewed_at) VALUES (?, ?, NOW())", [viewer.id, post.id]);

  const listed = await postService.listPosts({});
  const viewed = await postService.getViewedPosts(viewer.id);
  const detail = await postService.getPostById(post.id);

  expect(listed.posts).toHaveLength(1);
  expect(viewed.posts).toHaveLength(1);
  for (const result of [...listed.posts, ...viewed.posts, detail]) {
    expect(result).toMatchObject({ id: post.id, hot_score: 42.5, user_id: author.id });
    expect(result).not.toHaveProperty("embedding");
    expect(result).not.toHaveProperty("deleted_at");
    expect(result).not.toHaveProperty("email");
  }
});

it("returns created and updated posts without internal columns", async () => {
  const author = await createUser("author");

  const created = await postService.createPost(author.id, {
    title: "Office chair", content: "Ready to share", status: "inactive", type: "share",
    categoryId: 1, conditionLevel: 3, items: [{ title: "Chair", quantity: 1 }],
  });

  expect(created).toMatchObject({ title: "Office chair", user_id: author.id });
  expect(created).not.toHaveProperty("embedding");
  expect(created).not.toHaveProperty("deleted_at");

  await dbPool.execute("UPDATE posts SET embedding = ? WHERE id = ?", [
    JSON.stringify([0.1, 0.2, 0.3]), created.id,
  ]);
  const updated = await postService.updatePost(created.public_id, author.id, { title: "Updated chair" });

  expect(updated).toMatchObject({ title: "Updated chair", user_id: author.id });
  expect(updated).not.toHaveProperty("embedding");
  expect(updated).not.toHaveProperty("deleted_at");
});

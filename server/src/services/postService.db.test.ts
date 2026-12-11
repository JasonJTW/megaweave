import type { RowDataPacket } from "mysql2";
import dbPool from "../utils/db";
import { getCacheRedisClient, getVectorRedisClient } from "../utils/redis";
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

describe("deletePost Redis cleanup", () => {
  const zRem = jest.fn();
  const del = jest.fn();
  let warn: jest.SpyInstance;

  beforeEach(() => {
    zRem.mockReset().mockResolvedValue(1);
    del.mockReset().mockResolvedValue(1);
    jest.mocked(getCacheRedisClient).mockReset().mockReturnValue(
      { zRem } as unknown as ReturnType<typeof getCacheRedisClient>,
    );
    jest.mocked(getVectorRedisClient).mockReset().mockReturnValue(
      { del } as unknown as ReturnType<typeof getVectorRedisClient>,
    );
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => warn.mockRestore());

  it("soft deletes the post and warns when its vector cannot be removed", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    const error = new Error("READONLY");
    del.mockRejectedValueOnce(error);

    await expect(postService.deletePost(post.publicId, author.id)).resolves.toBeUndefined();

    const [rows] = await dbPool.execute<RowDataPacket[]>(
      "SELECT deleted_at FROM posts WHERE id = ?", [post.id],
    );
    expect(rows[0].deleted_at).toBeInstanceOf(Date);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`post:${post.id} del`), error);
  });

  it("warns when the deleted post cannot be removed from trending", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    const error = new Error("Connection closed");
    zRem.mockRejectedValueOnce(error);

    await expect(postService.deletePost(post.publicId, author.id)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("feed:trending zRem"), error);
  });

  it("warns separately for each failed Redis cleanup operation", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    const cacheError = new Error("Cache unavailable");
    const vectorError = new Error("Vector unavailable");
    zRem.mockRejectedValueOnce(cacheError);
    del.mockRejectedValueOnce(vectorError);

    await expect(postService.deletePost(post.publicId, author.id)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("feed:trending zRem"), cacheError);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`post:${post.id} del`), vectorError);
  });

  it("removes the deleted post from both Redis stores without warnings on success", async () => {
    const author = await createUser("author");
    const post = await createPost(author);

    await expect(postService.deletePost(post.publicId, author.id)).resolves.toBeUndefined();

    expect(zRem).toHaveBeenCalledWith("feed:trending", String(post.id));
    expect(del).toHaveBeenCalledWith(`post:${post.id}`);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps deletion successful and warns when getting the vector client throws", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    const error = new Error("Vector client not initialized");
    jest.mocked(getVectorRedisClient).mockImplementationOnce(() => { throw error; });

    await expect(postService.deletePost(post.publicId, author.id)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Redis"), error);
  });

});

describe("inTransaction hook", () => {
  const input = {
    title: "Office chair",
    content: "A chair ready to share",
    status: "active" as const,
    type: "share" as const,
    categoryId: 1,
    conditionLevel: 3,
    stagingKeys: ["staging/posts/chair.jpg"],
  };

  it("rolls back the created post and dispatches no image jobs when the hook throws", async () => {
    const { enqueuePostUploadImages } = jest.requireMock("../queue/queues");
    (enqueuePostUploadImages as jest.Mock).mockClear();
    const author = await createUser("author");
    await expect(
      postService.createPost(author.id, input, {
        inTransaction: async () => {
          throw new Error("ledger failed");
        },
      }),
    ).rejects.toThrow("ledger failed");
    const [rows] = await dbPool.query<RowDataPacket[]>("SELECT id FROM posts");
    expect(rows).toHaveLength(0);
    expect(enqueuePostUploadImages).not.toHaveBeenCalled();
  });
});

describe("updatePost trending cleanup", () => {
  it("removes a post from feed:trending when it goes inactive, and only then", async () => {
    const zRem = jest.fn().mockResolvedValue(1);
    jest.mocked(getCacheRedisClient).mockReset().mockReturnValue(
      { zRem } as unknown as ReturnType<typeof getCacheRedisClient>,
    );
    const author = await createUser("author");
    const post = await createPost(author);

    await postService.updatePost(post.publicId, author.id, { title: "Still active chair" });
    expect(zRem).not.toHaveBeenCalled();

    await postService.updatePost(post.publicId, author.id, { status: "inactive" });
    expect(zRem).toHaveBeenCalledWith("feed:trending", String(post.id));
  });
});

describe("updatePost concurrency", () => {
  it("keeps a take-down that commits after its first read", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    const other = await dbPool.getConnection();
    try {
      //* Uncommitted take-down: it holds the row lock, while updatePost's plain read before
      //* its transaction still sees the old active row (MVCC). updatePost then waits for the
      //* lock; the take-down commits while it waits.
      await other.beginTransaction();
      await other.execute(
        "UPDATE posts SET status = 'inactive', content = CONCAT(content, '[closed]') WHERE id = ?",
        [post.id],
      );
      const edit = postService.updatePost(post.publicId, author.id, { title: "Edited title here" });
      await new Promise((resolve) => setTimeout(resolve, 300));
      await other.commit();
      await edit;
    } finally {
      other.release();
    }

    const [[row]] = await dbPool.query<RowDataPacket[]>("SELECT title, status, content FROM posts WHERE id = ?", [
      post.id,
    ]);
    expect(row).toMatchObject({ title: "Edited title here", status: "inactive", content: "[closed]" });
  });
});

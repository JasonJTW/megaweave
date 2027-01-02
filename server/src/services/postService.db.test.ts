import type { ResultSetHeader, RowDataPacket } from "mysql2";
import dbPool from "../utils/db";
import { getCacheRedisClient, getVectorRedisClient } from "../utils/redis";
import { postService } from "./postService";
import { closeDatabase, resetDb } from "../testUtils/db/reset";
import {
  createOrg,
  createPost,
  createUnit,
  createUser,
} from "../testUtils/db/fixtures";

jest.mock("../queue/queues", () => ({
  enqueuePostUploadImages: jest.fn().mockResolvedValue(undefined),
  enqueuePostEmbedding: jest.fn().mockResolvedValue(undefined),
  enqueuePostDeleteImages: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../utils/redis");

beforeEach(resetDb);
afterAll(closeDatabase);

describe("writes with a one-connection pool", () => {
  const poolLimits = [
    "DB_CONNECTION_LIMIT",
    "API_DB_CONNECTION_LIMIT",
    "WORKER_DB_CONNECTION_LIMIT",
  ] as const;
  const originalLimits = poolLimits.map((name) => process.env[name]);
  let pendingWrite: Promise<RowDataPacket> | undefined;

  beforeAll(async () => {
    await closeDatabase();
    for (const name of poolLimits) process.env[name] = "1";
  });

  afterEach(async () => {
    // A timeout must not leave its connection held and starve the next test.
    await closeDatabase();
    await pendingWrite?.catch(() => {});
    pendingWrite = undefined;
  });

  afterAll(async () => {
    await closeDatabase();
    poolLimits.forEach((name, index) => {
      if (originalLimits[index] === undefined) delete process.env[name];
      else process.env[name] = originalLimits[index];
    });
  });

  it("creates an active post and updates its hot score within 5 seconds", async () => {
    jest.mocked(getCacheRedisClient).mockReturnValue({
      exists: jest.fn().mockResolvedValue(1),
      zAdd: jest.fn().mockResolvedValue(1),
    } as unknown as ReturnType<typeof getCacheRedisClient>);
    const author = await createUser("author");

    pendingWrite = postService.createPost(author.id, {
      title: "Office chair",
      content: "Ready to share",
      status: "active",
      type: "share",
      categoryId: 1,
      conditionLevel: 3,
      items: [{ title: "Chair", quantity: 1 }],
    });

    const post = await pendingWrite;
    expect(post).toMatchObject({ title: "Office chair", user_id: author.id });
    expect(post.hot_score).toBeGreaterThan(0);
  }, 5000);

  it("updates a post within 5 seconds", async () => {
    const author = await createUser("author");
    const post = await createPost(author);

    pendingWrite = postService.updatePost(post.publicId, author.id, {
      title: "Updated chair",
    });

    const updated = await pendingWrite;
    expect(updated).toMatchObject({
      title: "Updated chair",
      user_id: author.id,
    });
  }, 5000);
});

it("returns public post details without the embedding, deletion marker or author's email", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  await dbPool.execute(
    "UPDATE posts SET embedding = ?, hot_score = 42.5, content = ? WHERE id = ?",
    [JSON.stringify([0.1, 0.2, 0.3]), "Ready to share", post.id],
  );
  await dbPool.execute("INSERT INTO images (post_id, s3_key) VALUES (?, ?)", [
    post.id,
    "posts/chair.webp",
  ]);

  const detail = await postService.getPostByPublicId(post.publicId);

  expect(detail).toMatchObject({
    title: "share post",
    content: "Ready to share",
    hot_score: 42.5,
    user_id: author.id,
    author_user_id: author.id,
    username: author.name,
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
  await dbPool.execute(
    "UPDATE posts SET embedding = ?, hot_score = 42.5 WHERE id = ?",
    [JSON.stringify([0.1, 0.2, 0.3]), post.id],
  );
  await dbPool.execute(
    "INSERT INTO post_views (user_id, post_id, viewed_at) VALUES (?, ?, NOW())",
    [viewer.id, post.id],
  );

  const listed = await postService.listPosts({});
  const viewed = await postService.getViewedPosts(viewer.id);
  const detail = await postService.getPostById(post.id);

  expect(listed.posts).toHaveLength(1);
  expect(viewed.posts).toHaveLength(1);
  for (const result of [...listed.posts, ...viewed.posts, detail]) {
    expect(result).toMatchObject({
      id: post.id,
      hot_score: 42.5,
      user_id: author.id,
    });
    expect(result).not.toHaveProperty("embedding");
    expect(result).not.toHaveProperty("deleted_at");
    expect(result).not.toHaveProperty("email");
  }
});

it("returns created and updated posts without internal columns", async () => {
  const author = await createUser("author");

  const created = await postService.createPost(author.id, {
    title: "Office chair",
    content: "Ready to share",
    status: "inactive",
    type: "share",
    categoryId: 1,
    conditionLevel: 3,
    items: [{ title: "Chair", quantity: 1 }],
  });

  expect(created).toMatchObject({ title: "Office chair", user_id: author.id });
  expect(created).not.toHaveProperty("embedding");
  expect(created).not.toHaveProperty("deleted_at");

  await dbPool.execute("UPDATE posts SET embedding = ? WHERE id = ?", [
    JSON.stringify([0.1, 0.2, 0.3]),
    created.id,
  ]);
  const updated = await postService.updatePost(created.public_id, author.id, {
    title: "Updated chair",
  });

  expect(updated).toMatchObject({ title: "Updated chair", user_id: author.id });
  expect(updated).not.toHaveProperty("embedding");
  expect(updated).not.toHaveProperty("deleted_at");
});

describe("the type of a post", () => {
  const rowOf = async (id: number) =>
    (
      await dbPool.query<RowDataPacket[]>(
        "SELECT type, title FROM posts WHERE id = ?",
        [id],
      )
    )[0][0];

  it.each([
    ["share", "wish", "user"],
    ["wish", "share", "user"],
    ["share", "commons", "user"],
    ["share", "wish", "admin"],
  ] as const)(
    "can't be changed from %s to %s by the %s",
    async (type, other, role) => {
      const author = await createUser("author");
      const post = await createPost(author, { type });

      await expect(
        postService.updatePost(
          post.publicId,
          author.id,
          { type: other, title: "Another title" },
          role,
        ),
      ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_REQUEST" });

      expect(await rowOf(post.id)).toEqual({ type, title: `${type} post` });
    },
  );

  it.each([
    ["the same type", { type: "wish" }] as const,
    ["none", {}] as const,
  ])("stays when an edit names %s", async (_name, edit) => {
    const author = await createUser("author");
    const post = await createPost(author, { type: "wish" });

    await postService.updatePost(post.publicId, author.id, {
      ...edit,
      title: "Another title",
    });

    expect(await rowOf(post.id)).toEqual({
      type: "wish",
      title: "Another title",
    });
  });
});

describe("deletePost Redis cleanup", () => {
  const zRem = jest.fn();
  const del = jest.fn();
  let warn: jest.SpyInstance;

  beforeEach(() => {
    zRem.mockReset().mockResolvedValue(1);
    del.mockReset().mockResolvedValue(1);
    jest
      .mocked(getCacheRedisClient)
      .mockReset()
      .mockReturnValue({ zRem } as unknown as ReturnType<
        typeof getCacheRedisClient
      >);
    jest
      .mocked(getVectorRedisClient)
      .mockReset()
      .mockReturnValue({ del } as unknown as ReturnType<
        typeof getVectorRedisClient
      >);
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => warn.mockRestore());

  it("soft deletes the post and warns when its vector cannot be removed", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    const error = new Error("READONLY");
    del.mockRejectedValueOnce(error);

    await expect(
      postService.deletePost(post.publicId, author.id),
    ).resolves.toBeUndefined();

    const [rows] = await dbPool.execute<RowDataPacket[]>(
      "SELECT deleted_at FROM posts WHERE id = ?",
      [post.id],
    );
    expect(rows[0].deleted_at).toBeInstanceOf(Date);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`post:${post.id} del`),
      error,
    );
  });

  it("warns when the deleted post cannot be removed from trending", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    const error = new Error("Connection closed");
    zRem.mockRejectedValueOnce(error);

    await expect(
      postService.deletePost(post.publicId, author.id),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("feed:trending zRem"),
      error,
    );
  });

  it("warns separately for each failed Redis cleanup operation", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    const cacheError = new Error("Cache unavailable");
    const vectorError = new Error("Vector unavailable");
    zRem.mockRejectedValueOnce(cacheError);
    del.mockRejectedValueOnce(vectorError);

    await expect(
      postService.deletePost(post.publicId, author.id),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("feed:trending zRem"),
      cacheError,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`post:${post.id} del`),
      vectorError,
    );
  });

  it("removes the deleted post from both Redis stores without warnings on success", async () => {
    const author = await createUser("author");
    const post = await createPost(author);

    await expect(
      postService.deletePost(post.publicId, author.id),
    ).resolves.toBeUndefined();

    expect(zRem).toHaveBeenCalledWith("feed:trending", String(post.id));
    expect(del).toHaveBeenCalledWith(`post:${post.id}`);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps deletion successful and warns when getting the vector client throws", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    const error = new Error("Vector client not initialized");
    jest.mocked(getVectorRedisClient).mockImplementationOnce(() => {
      throw error;
    });

    await expect(
      postService.deletePost(post.publicId, author.id),
    ).resolves.toBeUndefined();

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

describe("updatePost trending synchronization", () => {
  it("restores an aged post with a zero hot score on reactivation", async () => {
    const zAdd = jest.fn().mockResolvedValue(1);
    jest.mocked(getCacheRedisClient).mockReturnValue({
      zAdd,
      zRem: jest.fn().mockResolvedValue(1),
      exists: jest.fn().mockResolvedValue(1),
    } as unknown as ReturnType<typeof getCacheRedisClient>);
    const author = await createUser("author");
    const post = await createPost(author);
    await dbPool.execute(
      "UPDATE posts SET created_at = NOW() - INTERVAL 60 DAY WHERE id = ?",
      [post.id],
    );

    await postService.updatePost(post.publicId, author.id, {
      status: "inactive",
    });
    await postService.updatePost(post.publicId, author.id, {
      status: "active",
    });

    expect(zAdd).toHaveBeenCalledWith("feed:trending", {
      score: 0,
      value: String(post.id),
    });
  });

  it("restores a reactivated post to an existing trending ranking", async () => {
    const zRem = jest.fn().mockResolvedValue(1);
    const zAdd = jest.fn().mockResolvedValue(1);
    const exists = jest.fn().mockResolvedValue(1);
    jest.mocked(getCacheRedisClient).mockReturnValue({
      zRem,
      zAdd,
      exists,
    } as unknown as ReturnType<typeof getCacheRedisClient>);
    const author = await createUser("author");
    const post = await createPost(author);

    await postService.updatePost(post.publicId, author.id, {
      status: "inactive",
    });
    expect(zRem).toHaveBeenCalledWith("feed:trending", String(post.id));
    expect(zAdd).not.toHaveBeenCalled();

    await postService.updatePost(post.publicId, author.id, {
      status: "active",
    });
    expect(exists).toHaveBeenCalledWith("feed:trending");
    expect(zAdd).toHaveBeenCalledWith("feed:trending", {
      score: expect.any(Number),
      value: String(post.id),
    });
    expect(zAdd.mock.calls[0][1].score).toBeGreaterThan(0);

    await postService.updatePost(post.publicId, author.id, {
      status: "active",
      title: "Still active chair",
    });
    expect(zAdd).toHaveBeenCalledTimes(1);
  });

  it.each([
    { keyExists: 0, audienceTier: "public" as const },
    { keyExists: 1, audienceTier: "internal" as const },
    { keyExists: 1, audienceTier: "members" as const },
  ])(
    "does not add a reactivated $audienceTier post when keyExists=$keyExists",
    async ({ keyExists, audienceTier }) => {
      const zAdd = jest.fn().mockResolvedValue(1);
      jest.mocked(getCacheRedisClient).mockReturnValue({
        zAdd,
        zRem: jest.fn().mockResolvedValue(1),
        exists: jest.fn().mockResolvedValue(keyExists),
      } as unknown as ReturnType<typeof getCacheRedisClient>);
      const author = await createUser("author");
      const org = await createOrg("Organization");
      const unitId = await createUnit(org, "Office");
      const post = await createPost(author, {
        org: { orgId: org.id, unitId },
        audienceTier,
      });
      await postService.updatePost(post.publicId, author.id, {
        status: "inactive",
      });

      await postService.updatePost(post.publicId, author.id, {
        status: "active",
      });

      expect(zAdd).not.toHaveBeenCalled();
    },
  );

  it("removes a post from feed:trending when it goes inactive, and only then", async () => {
    const zRem = jest.fn().mockResolvedValue(1);
    jest
      .mocked(getCacheRedisClient)
      .mockReset()
      .mockReturnValue({ zRem } as unknown as ReturnType<
        typeof getCacheRedisClient
      >);
    const author = await createUser("author");
    const post = await createPost(author);

    await postService.updatePost(post.publicId, author.id, {
      title: "Still active chair",
    });
    expect(zRem).not.toHaveBeenCalled();

    await postService.updatePost(post.publicId, author.id, {
      status: "inactive",
    });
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
      const edit = postService.updatePost(post.publicId, author.id, {
        title: "Edited title here",
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      await other.commit();
      await edit;
    } finally {
      other.release();
    }

    const [[row]] = await dbPool.query<RowDataPacket[]>(
      "SELECT title, status, content FROM posts WHERE id = ?",
      [post.id],
    );
    expect(row).toMatchObject({
      title: "Edited title here",
      status: "inactive",
      content: "[closed]",
    });
  });
});

describe("updatePost items", () => {
  type WeaveStatus =
    | "requested"
    | "approved"
    | "completed"
    | "cancelled"
    | "declined"
    | "withdrawn";

  async function setup() {
    const author = await createUser("author");
    const receiver = await createUser("receiver");
    const post = await createPost(author, {
      items: [
        { title: "Chair", quantity: 1 },
        { title: "Desk", quantity: 2 },
      ],
    });
    const [chairId, deskId] = post.itemIds;
    return { author, receiver, post, chairId, deskId };
  }

  async function weaveOn(
    postId: number,
    giverId: number,
    receiverId: number,
    itemId: number,
    status: WeaveStatus,
  ): Promise<number> {
    const [weave] = await dbPool.execute<ResultSetHeader>(
      "INSERT INTO weaves (post_id, giver_id, receiver_id, status) VALUES (?, ?, ?, ?)",
      [postId, giverId, receiverId, status],
    );
    const [line] = await dbPool.execute<ResultSetHeader>(
      "INSERT INTO weave_items (weave_id, item_id, quantity) VALUES (?, ?, 1)",
      [weave.insertId, itemId],
    );
    return line.insertId;
  }

  async function itemsOf(postId: number) {
    const [rows] = await dbPool.execute<RowDataPacket[]>(
      "SELECT id, title, quantity FROM items WHERE post_id = ? ORDER BY id",
      [postId],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      title: r.title,
      quantity: r.quantity,
    }));
  }

  async function weaveItemOf(lineId: number) {
    const [[row]] = await dbPool.execute<RowDataPacket[]>(
      "SELECT item_id FROM weave_items WHERE id = ?",
      [lineId],
    );
    return row.item_id === null ? null : Number(row.item_id);
  }

  async function postTitleOf(postId: number) {
    const [[row]] = await dbPool.execute<RowDataPacket[]>(
      "SELECT title FROM posts WHERE id = ?",
      [postId],
    );
    return row.title;
  }

  it("keeps every item id when an edit resends the same items", async () => {
    const { author, receiver, post, chairId, deskId } = await setup();
    const line = await weaveOn(
      post.id,
      author.id,
      receiver.id,
      chairId,
      "approved",
    );

    await postService.updatePost(post.publicId, author.id, {
      title: "Edited title here",
      content: "Edited content",
      items: [
        { id: chairId, title: "Chair", quantity: 1 },
        { id: deskId, title: "Desk", quantity: 2 },
      ],
    });

    expect(await itemsOf(post.id)).toEqual([
      { id: chairId, title: "Chair", quantity: 1 },
      { id: deskId, title: "Desk", quantity: 2 },
    ]);
    expect(await weaveItemOf(line)).toBe(chairId);
  });

  it("renames an item in place, also one in a requested weave", async () => {
    const { author, receiver, post, chairId, deskId } = await setup();
    const line = await weaveOn(
      post.id,
      author.id,
      receiver.id,
      chairId,
      "requested",
    );

    await postService.updatePost(post.publicId, author.id, {
      items: [
        { id: chairId, title: "Stool", quantity: 1 },
        { id: deskId, title: "Desk", quantity: 2 },
      ],
    });

    expect(await itemsOf(post.id)).toEqual([
      { id: chairId, title: "Stool", quantity: 1 },
      { id: deskId, title: "Desk", quantity: 2 },
    ]);
    expect(await weaveItemOf(line)).toBe(chairId);
  });

  it("changes an item's quantity in place and leaves the others alone", async () => {
    const { author, post, chairId, deskId } = await setup();

    await postService.updatePost(post.publicId, author.id, {
      items: [
        { id: chairId, title: "Chair", quantity: 4 },
        { id: deskId, title: "Desk", quantity: 2 },
      ],
    });

    expect(await itemsOf(post.id)).toEqual([
      { id: chairId, title: "Chair", quantity: 4 },
      { id: deskId, title: "Desk", quantity: 2 },
    ]);
  });

  it("adds an item sent without an id", async () => {
    const { author, post, chairId, deskId } = await setup();

    await postService.updatePost(post.publicId, author.id, {
      items: [
        { id: chairId, title: "Chair", quantity: 1 },
        { id: deskId, title: "Desk", quantity: 2 },
        { title: "Lamp", quantity: 3 },
      ],
    });

    const items = await itemsOf(post.id);
    expect(items).toHaveLength(3);
    expect(items.slice(0, 2)).toEqual([
      { id: chairId, title: "Chair", quantity: 1 },
      { id: deskId, title: "Desk", quantity: 2 },
    ]);
    expect(items[2]).toMatchObject({ title: "Lamp", quantity: 3 });
  });

  it("deletes an item left out of the edit", async () => {
    const { author, post, chairId, deskId } = await setup();

    await postService.updatePost(post.publicId, author.id, {
      items: [{ id: deskId, title: "Desk", quantity: 2 }],
    });

    expect(await itemsOf(post.id)).toEqual([
      { id: deskId, title: "Desk", quantity: 2 },
    ]);
    expect(chairId).not.toBe(deskId);
  });

  it.each(["requested", "approved"] as const)(
    "rejects removing an item in a %s weave and rolls the whole edit back",
    async (status) => {
      const { author, receiver, post, chairId, deskId } = await setup();
      const line = await weaveOn(
        post.id,
        author.id,
        receiver.id,
        chairId,
        status,
      );
      const before = await itemsOf(post.id);

      await expect(
        postService.updatePost(post.publicId, author.id, {
          title: "Edited title here",
          items: [
            { id: deskId, title: "Desk", quantity: 5 },
            { title: "Lamp", quantity: 1 },
          ],
        }),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "ITEM_IN_ACTIVE_WEAVE",
      });

      expect(await postTitleOf(post.id)).toBe("share post");
      expect(await itemsOf(post.id)).toEqual(before);
      expect(await weaveItemOf(line)).toBe(chairId);
    },
  );

  it("deletes an item referenced only by closed weaves", async () => {
    const { author, receiver, post, chairId, deskId } = await setup();
    for (const status of [
      "completed",
      "cancelled",
      "declined",
      "withdrawn",
    ] as const) {
      await weaveOn(post.id, author.id, receiver.id, chairId, status);
    }

    await postService.updatePost(post.publicId, author.id, {
      items: [{ id: deskId, title: "Desk", quantity: 2 }],
    });

    expect(await itemsOf(post.id)).toEqual([
      { id: deskId, title: "Desk", quantity: 2 },
    ]);
  });

  it("rejects an item id from another post and changes neither post", async () => {
    const { author, post, chairId, deskId } = await setup();
    const other = await createPost(author, {
      items: [{ title: "Sofa", quantity: 1 }],
    });
    const before = await itemsOf(post.id);

    await expect(
      postService.updatePost(post.publicId, author.id, {
        title: "Edited title here",
        items: [
          { id: chairId, title: "Chair", quantity: 1 },
          { id: deskId, title: "Desk", quantity: 2 },
          { id: other.itemIds[0], title: "Sofa", quantity: 9 },
        ],
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_REQUEST" });

    expect(await postTitleOf(post.id)).toBe("share post");
    expect(await itemsOf(post.id)).toEqual(before);
    expect(await itemsOf(other.id)).toEqual([
      { id: other.itemIds[0], title: "Sofa", quantity: 1 },
    ]);
  });

  it("rejects an item id sent twice and rolls back", async () => {
    const { author, post, chairId } = await setup();
    const before = await itemsOf(post.id);

    await expect(
      postService.updatePost(post.publicId, author.id, {
        title: "Edited title here",
        items: [
          { id: chairId, title: "Chair", quantity: 3 },
          { id: chairId, title: "Stool", quantity: 1 },
        ],
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_REQUEST" });

    expect(await postTitleOf(post.id)).toBe("share post");
    expect(await itemsOf(post.id)).toEqual(before);
  });
});

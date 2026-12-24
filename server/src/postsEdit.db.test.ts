/**
 * PUT /api/posts/:publicId 的 items 以 id 對應既有物品（#120）：錯誤經 errorMiddleware 回 { code }
 */
import express from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { request } from "./testUtils/testApi";
import postsRouter from "./posts";
import dbPool from "./utils/db";
import { getUserFromRequest } from "./session";
import { errorMiddleware } from "./utils/errorHandler";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import { createPost, createUser, type TestUser } from "./testUtils/db/fixtures";

jest.mock("./queue/queues", () => ({
  enqueuePostUploadImages: jest.fn().mockResolvedValue(undefined),
  enqueuePostEmbedding: jest.fn().mockResolvedValue(undefined),
  enqueuePostDeleteImages: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("./utils/redis");
jest.mock("./services/embeddingService");

jest.mock("./session", () =>
  jest.requireActual("./testUtils/mockSessionModule").mockSessionModule(),
);

let viewer: TestUser;
beforeEach(resetDb);
afterAll(closeDatabase);

function signIn(user: TestUser) {
  viewer = user;
  jest.mocked(getUserFromRequest).mockResolvedValue({
    userId: user.id,
    public_id: user.publicId,
    username: user.name,
    email: `${user.name}@test.local`,
    role: "user",
    joined_at: new Date("2026-01-01T00:00:00Z"),
  });
}

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/posts", postsRouter);
  app.use(errorMiddleware);
  return app;
}

async function setup() {
  signIn(await createUser("author"));
  const receiver = await createUser("receiver");
  const post = await createPost(viewer, {
    items: [
      { title: "Chair", quantity: 1 },
      { title: "Desk", quantity: 2 },
    ],
  });
  return { receiver, post, chairId: post.itemIds[0], deskId: post.itemIds[1] };
}

it("responds 409 ITEM_IN_ACTIVE_WEAVE when an edit leaves out an item in an in-progress weave", async () => {
  const { receiver, post, chairId, deskId } = await setup();
  const [weave] = await dbPool.execute<ResultSetHeader>(
    "INSERT INTO weaves (post_id, giver_id, receiver_id, status) VALUES (?, ?, ?, 'requested')",
    [post.id, viewer.id, receiver.id],
  );
  await dbPool.execute(
    "INSERT INTO weave_items (weave_id, item_id, quantity) VALUES (?, ?, 1)",
    [weave.insertId, chairId],
  );

  const res = await request(makeApp())
    .put(`/api/posts/${post.publicId}`)
    .send({ items: [{ id: deskId, title: "Desk", quantity: 2 }] });

  expect(res.status).toBe(409);
  expect(res.body.code).toBe("ITEM_IN_ACTIVE_WEAVE");
});

it("responds 400 INVALID_REQUEST for an item id of another post", async () => {
  const { post, chairId } = await setup();
  const other = await createPost(viewer, {
    items: [{ title: "Sofa", quantity: 1 }],
  });

  const res = await request(makeApp())
    .put(`/api/posts/${post.publicId}`)
    .send({
      items: [
        { id: chairId, title: "Chair", quantity: 1 },
        { id: other.itemIds[0], title: "Sofa", quantity: 1 },
      ],
    });

  expect(res.status).toBe(400);
  expect(res.body.code).toBe("INVALID_REQUEST");
});

it("responds 400 VALIDATION_FAILED for item titles that differ only in case", async () => {
  const { post, chairId } = await setup();

  const res = await request(makeApp())
    .put(`/api/posts/${post.publicId}`)
    .send({
      items: [
        { id: chairId, title: "Chair", quantity: 1 },
        { title: "chair ", quantity: 1 },
      ],
    });

  expect(res.status).toBe(400);
  expect(res.body.code).toBe("VALIDATION_FAILED");
});

it("keeps the ids of items sent back with them", async () => {
  const { post, chairId, deskId } = await setup();

  const res = await request(makeApp())
    .put(`/api/posts/${post.publicId}`)
    .send({
      title: "Edited title here",
      items: [
        { id: chairId, title: "Stool", quantity: 1 },
        { id: deskId, title: "Desk", quantity: 2 },
      ],
    });

  expect(res.status).toBe(200);
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT id, title FROM items WHERE post_id = ? ORDER BY id",
    [post.id],
  );
  expect(rows.map((r) => [Number(r.id), r.title])).toEqual([
    [chairId, "Stool"],
    [deskId, "Desk"],
  ]);
});

it("responds 409 ITEM_QUANTITY_BELOW_RESERVED when a kept item drops below what approved weaves reserved", async () => {
  const { post, chairId, deskId } = await setup();
  await dbPool.execute("UPDATE items SET reserved_quantity = 2 WHERE id = ?", [
    deskId,
  ]);

  const res = await request(makeApp())
    .put(`/api/posts/${post.publicId}`)
    .send({
      items: [
        { id: chairId, title: "Chair", quantity: 1 },
        { id: deskId, title: "Desk", quantity: 1 },
      ],
    });

  expect(res.status).toBe(409);
  expect(res.body).toMatchObject({
    code: "ITEM_QUANTITY_BELOW_RESERVED",
    params: { title: "Desk", reserved: 2 },
  });
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT quantity FROM items WHERE id = ?",
    [deskId],
  );
  expect(Number(rows[0].quantity)).toBe(2);
});

it("keeps a kept item's quantity at exactly what approved weaves reserved", async () => {
  const { post, chairId, deskId } = await setup();
  await dbPool.execute("UPDATE items SET reserved_quantity = 1 WHERE id = ?", [
    deskId,
  ]);

  const res = await request(makeApp())
    .put(`/api/posts/${post.publicId}`)
    .send({
      items: [
        { id: chairId, title: "Chair", quantity: 1 },
        { id: deskId, title: "Desk", quantity: 1 },
      ],
    });

  expect(res.status).toBe(200);
});

//* #379：Weave 完成會把庫存扣到 0，這樣的物品編輯時留在 0；其他物品至少 1
describe("an item at quantity 0", () => {
  async function editQuantity(stored: number, sent: number) {
    const { post, chairId, deskId } = await setup();
    await dbPool.execute("UPDATE items SET quantity = ? WHERE id = ?", [
      stored,
      chairId,
    ]);
    const res = await request(makeApp())
      .put(`/api/posts/${post.publicId}`)
      .send({
        title: "Edited title here",
        items: [
          { id: chairId, title: "Chair", quantity: sent },
          { id: deskId, title: "Desk", quantity: 2 },
        ],
      });
    const [[row]] = await dbPool.execute<RowDataPacket[]>(
      `SELECT i.quantity, p.title FROM items i JOIN posts p ON p.id = i.post_id
       WHERE i.id = ?`,
      [chairId],
    );
    return { res, saved: { quantity: Number(row.quantity), title: row.title } };
  }

  it("stays at 0 while the rest of the post is edited", async () => {
    const { res, saved } = await editQuantity(0, 0);

    expect(res.status).toBe(200);
    expect(saved).toEqual({ quantity: 0, title: "Edited title here" });
  });

  it("can be restocked", async () => {
    const { res, saved } = await editQuantity(0, 3);

    expect(res.status).toBe(200);
    expect(saved.quantity).toBe(3);
  });

  it("is refused when the item still has stock, and nothing is saved", async () => {
    const { res, saved } = await editQuantity(1, 0);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
    expect(saved.quantity).toBe(1);
    expect(saved.title).not.toBe("Edited title here");
  });

  it("is refused for a new item", async () => {
    const { post, chairId } = await setup();

    const res = await request(makeApp())
      .put(`/api/posts/${post.publicId}`)
      .send({
        items: [
          { id: chairId, title: "Chair", quantity: 1 },
          { title: "Lamp", quantity: 0 },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
  });
});

it.each([
  ["a string", "x"],
  ["a fraction", 1.5],
  ["zero", 0],
])(
  "responds 400 INVALID_REQUEST for an item id that is %s",
  async (_label, id) => {
    const { post } = await setup();

    const res = await request(makeApp())
      .put(`/api/posts/${post.publicId}`)
      .send({ items: [{ id, title: "Chair", quantity: 1 }] });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
  },
);

//* 編輯只鎖貼文與 items：Weave 流程不論先鎖 weave（actOnWeave）還是先鎖貼文（層級變更、移交），都不會互鎖
describe("an edit running alongside a weave transaction on the same post", () => {
  async function requestedWeaveOn(
    post: { id: number },
    receiver: TestUser,
    itemId: number,
  ) {
    const [weave] = await dbPool.execute<ResultSetHeader>(
      "INSERT INTO weaves (post_id, giver_id, receiver_id, status) VALUES (?, ?, ?, 'requested')",
      [post.id, viewer.id, receiver.id],
    );
    await dbPool.execute(
      "INSERT INTO weave_items (weave_id, item_id, quantity) VALUES (?, ?, 1)",
      [weave.insertId, itemId],
    );
    return weave.insertId;
  }

  const pause = () => new Promise((resolve) => setTimeout(resolve, 300));

  it("weave first, then post (actOnWeave): the edit still sees the weave in progress", async () => {
    const { receiver, post, chairId, deskId } = await setup();
    const weaveId = await requestedWeaveOn(post, receiver, chairId);

    const action = await dbPool.getConnection();
    try {
      await action.beginTransaction();
      await action.execute("SELECT id FROM weaves WHERE id = ? FOR UPDATE", [
        weaveId,
      ]);

      const edit = request(makeApp())
        .put(`/api/posts/${post.publicId}`)
        .send({ items: [{ id: deskId, title: "Desk", quantity: 2 }] })
        .then((res) => res);
      await pause();

      await action.execute("SELECT id FROM posts WHERE id = ? FOR UPDATE", [
        post.id,
      ]);
      await action.execute(
        "UPDATE weaves SET status = 'declined' WHERE id = ?",
        [weaveId],
      );
      await action.commit();

      expect((await edit).body.code).toBe("ITEM_IN_ACTIVE_WEAVE");
    } finally {
      action.release();
    }
  });

  it("post first, then weave (tier change, handover): the edit waits, then sees the weave ended", async () => {
    const { receiver, post, chairId, deskId } = await setup();
    const weaveId = await requestedWeaveOn(post, receiver, chairId);

    const tierChange = await dbPool.getConnection();
    try {
      await tierChange.beginTransaction();
      await tierChange.execute("SELECT id FROM posts WHERE id = ? FOR UPDATE", [
        post.id,
      ]);

      const edit = request(makeApp())
        .put(`/api/posts/${post.publicId}`)
        .send({ items: [{ id: deskId, title: "Desk", quantity: 2 }] })
        .then((res) => res);
      await pause();

      await tierChange.execute(
        "SELECT id FROM weaves WHERE id = ? FOR UPDATE",
        [weaveId],
      );
      await tierChange.execute(
        "UPDATE weaves SET status = 'declined' WHERE id = ?",
        [weaveId],
      );
      await tierChange.commit();

      expect((await edit).status).toBe(200);
    } finally {
      tierChange.release();
    }
    const [rows] = await dbPool.execute<RowDataPacket[]>(
      "SELECT id FROM items WHERE post_id = ?",
      [post.id],
    );
    expect(rows.map((r) => Number(r.id))).toEqual([deskId]);
  });
});

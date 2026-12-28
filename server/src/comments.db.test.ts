import express from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import commentsRouter from "./comments";
import notificationsRouter from "./notifications";
import dbPool from "./utils/db";
import { errorMiddleware } from "./utils/errorHandler";
import { request } from "./testUtils/testApi";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import {
  addMember,
  createOrg,
  createPost,
  createUnit,
  createUser,
} from "./testUtils/db/fixtures";

let mockSessionUserId: number;
let mockSessionRole: "user" | "admin" = "user";
jest.mock("./middleware/auth", () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { userId: mockSessionUserId, role: mockSessionRole };
    next();
  },
  requireVerifiedEmail: (_req: unknown, _res: unknown, next: () => void) =>
    next(),
}));
jest.mock("./queue/queues", () => ({
  enqueueUserVectorUpdate: jest.fn().mockResolvedValue(undefined),
  enqueuePushDelivery: jest.fn().mockResolvedValue(undefined),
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
beforeEach(async () => {
  await resetDb();
  mockSessionRole = "user";
});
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

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/comments", commentsRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use(errorMiddleware);
  return app;
}

it.each([
  ["Org Admin", "outsider", "org", "Community org", true],
  ["Unit Contact", "outsider", "org_unit", "Community org · Supplies", true],
  ["former handler", "outsider", "anonymous", "org-anonymous", true],
  ["handler", "outsider", "org", "Community org", true],
  ["Org Admin", "member", "org", "replier", false],
  ["Unit Contact", "member", "org", "replier", false],
  ["other unit contact", "outsider", "org", "replier", false],
  ["org member", "outsider", "org", "replier", false],
  ["platform admin", "outsider", "org", "replier", false],
] as const)(
  "notification from %s to %s follows the %s display setting",
  async (role, audience, display, actorName, masked) => {
    const handler = await createUser("handler");
    const replier =
      role === "handler"
        ? handler
        : await createUser("replier", {
            avatarUrl: "replier.png",
            role: role === "platform admin" ? "admin" : "user",
          });
    const recipient = await createUser("recipient");
    const org = await createOrg("Community org");
    const unitId = await createUnit(org, "Supplies");
    await dbPool.execute(
      "UPDATE organizations SET publisher_display = ? WHERE id = ?",
      [display, org.id],
    );
    await addMember(org, handler, { contactOf: [unitId] });
    if (role === "Org Admin") await addMember(org, replier, { admin: true });
    if (role === "Unit Contact")
      await addMember(org, replier, { contactOf: [unitId] });
    if (role === "org member") await addMember(org, replier);
    if (role === "other unit contact") {
      const otherUnitId = await createUnit(org, "Other unit");
      await addMember(org, replier, { contactOf: [otherUnitId] });
    }
    if (audience === "member") await addMember(org, recipient);
    const post = await createPost(handler, { org: { orgId: org.id, unitId } });
    if (role === "former handler") {
      await dbPool.execute(
        `INSERT INTO org_handover_events
         (org_id, org_unit_id, post_id, from_user_id, to_user_id, operator_user_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [org.id, unitId, post.id, replier.id, handler.id, handler.id],
      );
    }
    const emit = jest.fn();
    const app = makeApp();
    app.set("io", { to: () => ({ emit }) });
    mockSessionUserId = recipient.id;
    const parentId = await commentOn(app, post.id);
    mockSessionUserId = replier.id;
    const replyId = await commentOn(app, post.id, { parentId });

    const senderId = masked ? null : replier.id;
    const [stored] = await dbPool.query<RowDataPacket[]>(
      "SELECT sender_id, params FROM notifications WHERE recipient_id = ? AND type = 'COMMENT_REPLY'",
      [recipient.id],
    );
    expect(stored).toEqual([
      expect.objectContaining({
        sender_id: senderId,
        params: { actorName },
      }),
    ]);
    mockSessionUserId = recipient.id;
    const response = await request(app).get("/api/notifications");
    expect(response.status).toBe(200);
    expect(response.body.notifications).toEqual([
      expect.objectContaining({
        type: "COMMENT_REPLY",
        sender_id: senderId,
        sender_name: masked ? null : "replier",
        sender_avatar: masked ? null : "replier.png",
        params: { actorName },
        content: `${actorName} replied to your comment`,
        link: `/item/${post.publicId}#comment-${replyId}`,
      }),
    ]);
    expect(emit).toHaveBeenCalledWith(
      "new_notification",
      expect.objectContaining({
        recipient_id: recipient.id,
        type: "COMMENT_REPLY",
        sender_id: senderId,
        params: { actorName },
      }),
    );
    if (masked) {
      const tree = await request(app).get(`/api/comments?post_id=${post.id}`);
      expect(tree.status).toBe(200);
      expect(tree.body.comments.all[0].children).toEqual([
        expect.objectContaining({
          id: replyId,
          username: actorName,
          avatar_url: null,
          user_id: null,
          public_id: `org-post:${post.publicId}`,
        }),
      ]);
    }
  },
);

async function commentOn(
  app: ReturnType<typeof makeApp>,
  postId: number,
  { parentId, itemId }: { parentId?: number; itemId?: number } = {},
): Promise<number> {
  const response = await request(app).post("/api/comments").send({
    post_id: postId,
    parent_id: parentId,
    item_id: itemId,
    content: "A comment",
  });
  expect(response.status).toBe(201);
  return response.body.comment.id;
}

async function expectPostCommentCount(postId: number, count: number) {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT comment_count FROM posts WHERE id = ?",
    [postId],
  );
  expect(rows[0].comment_count).toBe(count);
}

it("deleting a reply decreases its parent's reply_count by one", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  mockSessionUserId = author.id;
  const app = makeApp();
  const parentId = await commentOn(app, post.id);
  const replyId = await commentOn(app, post.id, { parentId });
  await commentOn(app, post.id, { parentId });

  const response = await request(app).delete(`/api/comments/${replyId}`);

  expect(response.status).toBe(200);
  const tree = await request(app).get(`/api/comments?post_id=${post.id}`);
  expect(tree.status).toBe(200);
  expect(tree.body.comments.all[0]).toMatchObject({
    id: parentId,
    reply_count: 1,
    children: [expect.objectContaining({ parent_id: parentId })],
  });
  expect(tree.body.comments.all[0].children).toHaveLength(1);
});

it.each(["root", "nested"])(
  "deleting a %s comment hides its descendants and keeps every comment count in agreement",
  async (level) => {
    const author = await createUser("author");
    const post = await createPost(author);
    mockSessionUserId = author.id;
    const app = makeApp();
    const rootId = await commentOn(app, post.id);
    const branchId = await commentOn(app, post.id, { parentId: rootId });
    const siblingId = await commentOn(app, post.id, { parentId: rootId });
    const replyId = await commentOn(app, post.id, { parentId: branchId });
    await commentOn(app, post.id, { parentId: replyId });
    const itemCommentId = await commentOn(app, post.id, {
      itemId: post.itemIds[0],
    });

    const response = await request(app).delete(
      `/api/comments/${level === "root" ? rootId : branchId}`,
    );

    expect(response.status).toBe(200);
    const tree = await request(app).get(`/api/comments?post_id=${post.id}`);
    const counts = await request(app).get(
      `/api/comments/counts?post_id=${post.id}`,
    );
    expect(tree.status).toBe(200);
    expect(counts.status).toBe(200);
    expect(tree.body.comments[`item_${post.itemIds[0]}`]).toEqual([
      expect.objectContaining({ id: itemCommentId, children: [] }),
    ]);
    if (level === "root") {
      expect(tree.body.comments.all).toEqual([]);
    } else {
      expect(tree.body.comments.all).toEqual([
        expect.objectContaining({
          id: rootId,
          reply_count: 1,
          children: [expect.objectContaining({ id: siblingId, children: [] })],
        }),
      ]);
    }
    expect(tree.body.total).toBe(level === "root" ? 1 : 3);
    expect(counts.body.counts).toEqual({
      all: level === "root" ? 0 : 2,
      [`item_${post.itemIds[0]}`]: 1,
    });
    await expectPostCommentCount(post.id, level === "root" ? 1 : 3);
  },
);

it.each(["delete", "put"] as const)(
  "%s on an already-deleted comment returns COMMENT_NOT_FOUND",
  async (method) => {
    const author = await createUser("author");
    const post = await createPost(author);
    mockSessionUserId = author.id;
    const app = makeApp();
    const commentId = await commentOn(app, post.id);
    expect(
      (await request(app).delete(`/api/comments/${commentId}`)).status,
    ).toBe(200);

    const api = request(app);
    const response = await api[method](`/api/comments/${commentId}`).send({
      content: "Updated comment",
    });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe("COMMENT_NOT_FOUND");
  },
);

it.each(["delete", "put"] as const)(
  "rejects %s by another user without changing comments or counts",
  async (method) => {
    const author = await createUser("author");
    const other = await createUser("other");
    const post = await createPost(author);
    mockSessionUserId = author.id;
    const app = makeApp();
    const parentId = await commentOn(app, post.id);
    const replyId = await commentOn(app, post.id, { parentId });
    mockSessionUserId = other.id;

    const api = request(app);
    const response = await api[method](`/api/comments/${parentId}`).send({
      content: "Unauthorized edit",
    });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("FORBIDDEN");
    const tree = await request(app).get(`/api/comments?post_id=${post.id}`);
    expect(tree.body.total).toBe(2);
    expect(tree.body.comments.all).toEqual([
      expect.objectContaining({
        id: parentId,
        reply_count: 1,
        children: [expect.objectContaining({ id: replyId })],
      }),
    ]);
    await expectPostCommentCount(post.id, 2);
  },
);

it("does not count an already-deleted descendant twice when deleting its ancestor", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  mockSessionUserId = author.id;
  const app = makeApp();
  const parentId = await commentOn(app, post.id);
  const replyId = await commentOn(app, post.id, { parentId });
  await commentOn(app, post.id, { parentId });
  expect((await request(app).delete(`/api/comments/${replyId}`)).status).toBe(
    200,
  );
  expect((await request(app).delete(`/api/comments/${parentId}`)).status).toBe(
    200,
  );

  const counts = await request(app).get(
    `/api/comments/counts?post_id=${post.id}`,
  );
  expect(counts.body.counts).toEqual({ all: 0 });
  await expectPostCommentCount(post.id, 0);
});

it("allows an unchanged edit of a live comment", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  mockSessionUserId = author.id;
  const app = makeApp();
  const commentId = await commentOn(app, post.id);

  const response = await request(app).put(`/api/comments/${commentId}`).send({
    content: "A comment",
  });

  expect(response.status).toBe(200);
  expect(response.body.content).toBe("A comment");
});

it.each(["put", "delete"] as const)(
  "allows an admin to %s another user's comment",
  async (method) => {
    const author = await createUser("author");
    const admin = await createUser("admin", { role: "admin" });
    const post = await createPost(author);
    mockSessionUserId = author.id;
    const app = makeApp();
    const commentId = await commentOn(app, post.id);
    mockSessionUserId = admin.id;
    mockSessionRole = "admin";

    const api = request(app);
    const response = await api[method](`/api/comments/${commentId}`).send({
      content: "Admin moderated comment",
    });

    expect(response.status).toBe(200);
    const tree = await request(app).get(`/api/comments?post_id=${post.id}`);
    if (method === "delete") {
      expect(tree.body.total).toBe(0);
    } else {
      expect(tree.body.comments.all[0]).toMatchObject({
        id: commentId,
        content: "Admin moderated comment",
      });
    }
  },
);

it("notifies a post's author with the public post link and accepts a numeric-string post_id", async () => {
  const author = await createUser("author");
  const commenter = await createUser("commenter");
  const post = await createPost(author);
  mockSessionUserId = commenter.id;
  const emit = jest.fn();
  const to = jest.fn(() => ({ emit }));
  const app = makeApp();
  app.set("io", { to });

  const response = await request(app)
    .post("/api/comments")
    .send({
      post_id: String(post.id),
      content: "Hello",
    });

  expect(response.status).toBe(201);
  expect(response.body.comment.post_id).toBe(post.id);
  expect(to).toHaveBeenCalledWith(`user_${author.id}`);
  expect(emit).toHaveBeenCalledWith(
    "new_notification",
    expect.objectContaining({
      recipient_id: author.id,
      type: "COMMENT",
      params: { actorName: commenter.name, postTitle: "share post" },
      link: `/item/${post.publicId}#comment-${response.body.comment.id}`,
    }),
  );
});

it.each([
  ["outsider", "internal"],
  ["outsider", "members"],
  ["member", "internal"],
  ["other-org", "members"],
] as const)(
  "rejects comments from %s on an %s org post without notifications",
  async (viewer, audienceTier) => {
    const author = await createUser("author");
    const commenter = await createUser("commenter");
    const org = await createOrg("Org");
    const unitId = await createUnit(org, "Unit");
    const post = await createPost(author, {
      org: { orgId: org.id, unitId },
      audienceTier,
    });
    if (viewer === "member") await addMember(org, commenter);
    if (viewer === "other-org") {
      const otherOrg = await createOrg("Other org");
      const otherUnitId = await createUnit(otherOrg, "Other unit");
      await addMember(otherOrg, commenter, { contactOf: [otherUnitId] });
    }
    mockSessionUserId = commenter.id;
    const emit = jest.fn();
    const to = jest.fn(() => ({ emit }));
    const app = makeApp();
    app.set("io", { to });

    const response = await request(app).post("/api/comments").send({
      post_id: post.id,
      content: "Invisible comment",
    });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe("POST_NOT_FOUND");
    expect(to).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    const [notifications] = await dbPool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS count FROM notifications",
    );
    const [comments] = await dbPool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS count FROM comments",
    );
    expect(notifications[0].count).toBe(0);
    expect(comments[0].count).toBe(0);
  },
);

it("notifies the owner when an internal org member comments on a visible org post", async () => {
  const author = await createUser("author");
  const commenter = await createUser("commenter");
  const org = await createOrg("Org");
  const unitId = await createUnit(org, "Unit");
  await addMember(org, commenter, { contactOf: [unitId] });
  const post = await createPost(author, {
    org: { orgId: org.id, unitId },
    audienceTier: "internal",
  });
  mockSessionUserId = commenter.id;
  const emit = jest.fn();
  const to = jest.fn(() => ({ emit }));
  const app = makeApp();
  app.set("io", { to });

  const response = await request(app).post("/api/comments").send({
    post_id: post.id,
    content: "Visible comment",
  });

  expect(response.status).toBe(201);
  expect(to).toHaveBeenCalledWith(`user_${author.id}`);
  expect(emit).toHaveBeenCalledWith(
    "new_notification",
    expect.objectContaining({
      recipient_id: author.id,
      type: "COMMENT",
      link: `/item/${post.publicId}#comment-${response.body.comment.id}`,
    }),
  );
  const [notifications] = await dbPool.query<RowDataPacket[]>(
    "SELECT recipient_id FROM notifications",
  );
  expect(notifications).toEqual([
    expect.objectContaining({ recipient_id: author.id }),
  ]);
});

describe("concurrent comment mutations", () => {
  beforeEach(async () => {
    await closeDatabase();
    for (const name of poolLimits) process.env[name] = "4";
  });
  afterEach(async () => {
    await closeDatabase();
    for (const name of poolLimits) process.env[name] = "1";
  });

  it("deletes a reply once without decrementing its parent's reply_count twice", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    mockSessionUserId = author.id;
    const app = makeApp();
    const parentId = await commentOn(app, post.id);
    const replyId = await commentOn(app, post.id, { parentId });

    const responses = await Promise.all([
      request(app).delete(`/api/comments/${replyId}`),
      request(app).delete(`/api/comments/${replyId}`),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 404,
    ]);
    expect(
      responses.find((response) => response.status === 404)?.body.code,
    ).toBe("COMMENT_NOT_FOUND");
    const tree = await request(app).get(`/api/comments?post_id=${post.id}`);
    expect(tree.body.total).toBe(1);
    expect(tree.body.comments.all).toEqual([
      expect.objectContaining({ id: parentId, reply_count: 0, children: [] }),
    ]);
    await expectPostCommentCount(post.id, 1);
  });

  it("includes a reply committed while ancestor deletion waits for the post lock", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    mockSessionUserId = author.id;
    const app = makeApp();
    const rootId = await commentOn(app, post.id);
    const writer = await dbPool.getConnection();
    await writer.beginTransaction();
    await writer.execute("SELECT id FROM posts WHERE id = ? FOR UPDATE", [
      post.id,
    ]);
    const [connections] = await writer.query<RowDataPacket[]>(
      "SELECT CONNECTION_ID() AS id",
    );
    const deletion = request(app)
      .delete(`/api/comments/${rootId}`)
      .then((response) => response);
    try {
      // Wait for the actual DB lock, so the delete has read the comment location
      // before the new reply commits. No request timing assumptions are needed.
      let waiting = false;
      const deadline = Date.now() + 3000;
      while (!waiting && Date.now() < deadline) {
        const [waits] = await dbPool.execute<RowDataPacket[]>(
          `SELECT COUNT(*) AS count FROM performance_schema.data_lock_waits w
           JOIN performance_schema.threads t ON t.THREAD_ID = w.BLOCKING_THREAD_ID
           WHERE t.PROCESSLIST_ID = ?`,
          [connections[0].id],
        );
        waiting = Number(waits[0].count) > 0;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await writer.execute(
        `INSERT INTO comments (post_id, user_id, content, parent_id, root_id, depth, path)
         VALUES (?, ?, 'Committed while deletion waited', ?, ?, 1, ?)`,
        [post.id, author.id, rootId, rootId, `/${rootId}`],
      );
      await writer.execute(
        "UPDATE comments SET reply_count = reply_count + 1 WHERE id = ?",
        [rootId],
      );
      await writer.commit();
      expect((await deletion).status).toBe(200);
    } finally {
      await writer.rollback();
      writer.release();
      await deletion;
    }

    const tree = await request(app).get(`/api/comments?post_id=${post.id}`);
    const counts = await request(app).get(
      `/api/comments/counts?post_id=${post.id}`,
    );
    expect(tree.body).toMatchObject({ total: 0, comments: { all: [] } });
    expect(counts.body.counts).toEqual({ all: 0 });
    await expectPostCommentCount(post.id, 0);
  });

  it("leaves no counted reply when its ancestor is deleted during reply creation", async () => {
    const author = await createUser("author");
    const post = await createPost(author);
    mockSessionUserId = author.id;
    const app = makeApp();
    const rootId = await commentOn(app, post.id);
    const parentId = await commentOn(app, post.id, { parentId: rootId });

    const [reply, deletion] = await Promise.all([
      request(app).post("/api/comments").send({
        post_id: post.id,
        parent_id: parentId,
        content: "Concurrent reply",
      }),
      request(app).delete(`/api/comments/${rootId}`),
    ]);

    expect(deletion.status).toBe(200);
    expect([201, 404]).toContain(reply.status);
    if (reply.status === 404) expect(reply.body.code).toBe("COMMENT_NOT_FOUND");
    const tree = await request(app).get(`/api/comments?post_id=${post.id}`);
    const counts = await request(app).get(
      `/api/comments/counts?post_id=${post.id}`,
    );
    expect(tree.body).toMatchObject({ total: 0, comments: { all: [] } });
    expect(counts.body.counts).toEqual({ all: 0 });
    await expectPostCommentCount(post.id, 0);
  });
});

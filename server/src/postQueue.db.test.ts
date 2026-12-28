import express from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import dbPool from "./utils/db";
import { postService, type CreatePostInput } from "./services/postService";
import {
  enqueuePostDeleteImages,
  enqueuePostEmbedding,
  enqueuePostUploadImages,
} from "./queue/queues";
import { reportFailure } from "./utils/failureReporter";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import {
  addMember,
  createOrg,
  createPost,
  createUnit,
  createUser,
  type TestUser,
} from "./testUtils/db/fixtures";
import { orgItemService } from "./services/orgItemService";
import postsRouter from "./posts";
import { request } from "./testUtils/testApi";
import { errorMiddleware } from "./utils/errorHandler";

let viewer: TestUser;
jest.mock("./middleware/auth", () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = {
      userId: viewer.id,
      public_id: viewer.publicId,
      role: "user",
      username: viewer.name,
    };
    next();
  },
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireVerifiedEmail: (_req: unknown, _res: unknown, next: () => void) =>
    next(),
}));
jest.mock("./session", () =>
  jest.requireActual("./testUtils/mockSessionModule").mockSessionModule(),
);

jest.mock("./queue/queues", () => ({
  enqueuePostUploadImages: jest.fn().mockResolvedValue(undefined),
  enqueuePostEmbedding: jest.fn().mockResolvedValue(undefined),
  enqueuePostDeleteImages: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("./utils/failureReporter", () => ({ reportFailure: jest.fn() }));

const input: CreatePostInput = {
  title: "Office chair",
  content: "A chair ready to share",
  status: "inactive",
  type: "share",
  categoryId: 1,
  conditionLevel: 3,
  stagingKeys: ["staging/chair.webp"],
  items: [{ title: "Chair", quantity: 1 }],
};

beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  for (const enqueue of [
    enqueuePostUploadImages,
    enqueuePostEmbedding,
    enqueuePostDeleteImages,
  ]) {
    (enqueue as jest.Mock).mockReset().mockResolvedValue(undefined);
  }
});
afterAll(closeDatabase);

it.each([
  ["post-image", enqueuePostUploadImages],
  ["post-embedding", enqueuePostEmbedding],
] as const)(
  "returns the committed post when %s enqueue fails",
  async (queue, enqueue) => {
    const user = await createUser("author");
    const error = new Error("Redis unavailable");
    jest.mocked(enqueue).mockRejectedValueOnce(error);

    const post = await postService.createPost(user.id, input);

    expect(post.title).toBe(input.title);
    const [posts] = await dbPool.execute<RowDataPacket[]>(
      "SELECT id FROM posts WHERE id = ?",
      [post.id],
    );
    const [images] = await dbPool.execute<RowDataPacket[]>(
      "SELECT s3_key FROM images WHERE post_id = ?",
      [post.id],
    );
    expect(posts).toHaveLength(1);
    expect(images).toHaveLength(1);
    expect(enqueuePostUploadImages).toHaveBeenCalledTimes(1);
    expect(enqueuePostEmbedding).toHaveBeenCalledTimes(1);
    expect(reportFailure).toHaveBeenCalledTimes(1);
    expect(reportFailure).toHaveBeenCalledWith("QUEUE_ENQUEUE_FAILED", error, {
      queue,
      postId: post.id,
    });
  },
);

it.each([enqueuePostUploadImages, enqueuePostEmbedding])(
  "POST /api/posts returns 201 for a committed post despite enqueue failure %#",
  async (enqueue) => {
    viewer = await createUser("author");
    jest.mocked(enqueue).mockRejectedValueOnce(new Error("Redis unavailable"));
    const app = express();
    app.use(express.json());
    app.use("/api/posts", postsRouter);
    app.use(errorMiddleware);

    const response = await request(app)
      .post("/api/posts")
      .send({
        ...input,
        expiresAt: "2030-01-01T00:00:00.000Z",
      });

    expect(response.status).toBe(201);
    expect(response.body.post).toMatchObject({
      title: input.title,
      user_id: viewer.id,
    });
    const persisted = await postService.getPostById(response.body.post.id);
    expect(persisted?.images).toHaveLength(1);
  },
);

it.each([
  { failUpload: true, failEmbedding: false, queues: ["post-image"] },
  { failUpload: false, failEmbedding: true, queues: ["post-embedding"] },
  {
    failUpload: true,
    failEmbedding: true,
    queues: ["post-image", "post-embedding"],
  },
])(
  "persists edits and reports each failed enqueue: $queues",
  async ({ failUpload, failEmbedding, queues }) => {
    const user = await createUser("author");
    const existing = await createPost(user);
    const error = new Error("Redis unavailable");
    if (failUpload)
      jest.mocked(enqueuePostUploadImages).mockRejectedValueOnce(error);
    if (failEmbedding)
      jest.mocked(enqueuePostEmbedding).mockRejectedValueOnce(error);

    const updated = await postService.updatePost(existing.publicId, user.id, {
      title: "Updated chair",
      stagingKeys: ["staging/new-chair.webp"],
    });

    expect(updated.title).toBe("Updated chair");
    expect((await postService.getPostById(existing.id))?.title).toBe(
      "Updated chair",
    );
    expect(enqueuePostUploadImages).toHaveBeenCalledTimes(1);
    expect(enqueuePostEmbedding).toHaveBeenCalledTimes(1);
    expect(reportFailure).toHaveBeenCalledTimes(queues.length);
    for (const queue of queues) {
      expect(reportFailure).toHaveBeenCalledWith(
        "QUEUE_ENQUEUE_FAILED",
        error,
        { queue, postId: existing.id },
      );
    }
  },
);

it.each([false, true])(
  "enqueues image deletion only after commit (enqueue fails: %s)",
  async (fails) => {
    const user = await createUser("author");
    const existing = await createPost(user);
    const [image] = await dbPool.execute<ResultSetHeader>(
      "INSERT INTO images (post_id, s3_key) VALUES (?, ?)",
      [existing.id, "posts/old.webp"],
    );
    const error = new Error("Redis unavailable");
    let rowsAtEnqueue: number | undefined;
    jest.mocked(enqueuePostDeleteImages).mockImplementationOnce(async () => {
      const observer = await dbPool.getConnection();
      try {
        const [rows] = await observer.execute<RowDataPacket[]>(
          "SELECT id FROM images WHERE id = ?",
          [image.insertId],
        );
        rowsAtEnqueue = rows.length;
      } finally {
        observer.release();
      }
      if (fails) throw error;
      return undefined as never;
    });

    const updated = await postService.updatePost(existing.publicId, user.id, {
      title: "Chair without photo",
      deleteImageIds: [image.insertId],
    });

    expect(rowsAtEnqueue).toBe(0);
    expect(updated.title).toBe("Chair without photo");
    expect((await postService.getPostById(existing.id))?.images).toHaveLength(
      0,
    );
    expect(enqueuePostDeleteImages).toHaveBeenCalledWith({
      s3Keys: ["posts/old.webp"],
    });
    expect(enqueuePostEmbedding).toHaveBeenCalledTimes(1);
    if (fails) {
      expect(reportFailure).toHaveBeenCalledTimes(1);
      expect(reportFailure).toHaveBeenCalledWith(
        "QUEUE_ENQUEUE_FAILED",
        error,
        { queue: "post-image", postId: existing.id },
      );
    } else {
      expect(reportFailure).not.toHaveBeenCalled();
    }
  },
);

it.each([
  ["post-image", enqueuePostUploadImages],
  ["post-embedding", enqueuePostEmbedding],
] as const)(
  "returns the committed org item when %s enqueue fails",
  async (queue, enqueue) => {
    const user = await createUser("contact");
    const org = await createOrg("Acme");
    const unitId = await createUnit(org, "IT");
    await addMember(org, user, { contactOf: [unitId] });
    const access = await orgItemService.requireAccess(org.publicId, user.id);
    const error = new Error("Redis unavailable");
    jest.mocked(enqueue).mockRejectedValueOnce(error);

    const item = await orgItemService.createItem(access, user.id, {
      unitId,
      title: "Office chair",
      content: "Ready to share",
      orgCategory: "office_chair",
      quantity: 1,
      unitWeightKg: 10,
      conditionLevel: 3,
      assetNumber: null,
      estimatedValueTwd: null,
      stagingKeys: ["staging/chair.webp"],
    });

    expect(item).toMatchObject({
      title: "Office chair",
      audienceTier: "internal",
    });
    expect(item.s3Keys).toHaveLength(1);
    const [posts] = await dbPool.execute<RowDataPacket[]>(
      "SELECT id FROM posts WHERE public_id = ?",
      [item.id],
    );
    expect(posts).toHaveLength(1);
    const [images] = await dbPool.execute<RowDataPacket[]>(
      "SELECT id FROM images WHERE post_id = ?",
      [posts[0].id],
    );
    expect(images).toHaveLength(1);
    expect(enqueuePostUploadImages).toHaveBeenCalledTimes(1);
    expect(enqueuePostEmbedding).toHaveBeenCalledTimes(1);
    expect(reportFailure).toHaveBeenCalledTimes(1);
    expect(reportFailure).toHaveBeenCalledWith("QUEUE_ENQUEUE_FAILED", error, {
      queue,
      postId: posts[0].id,
    });
  },
);

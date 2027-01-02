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
import { MAX_IMAGE_UPLOAD_BYTES } from "./queue/concurrency";
import { defaultImageStorage } from "./storage/ImageStorage";
import postsRouter from "./posts";
import { request } from "./testUtils/testApi";
import { errorMiddleware } from "./utils/errorHandler";

let viewer: TestUser;

function api() {
  const app = express();
  app.use(express.json());
  app.use("/api/posts", postsRouter);
  app.use(errorMiddleware);
  return request(app);
}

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
  stagingKeys: ["staging/posts/chair.webp"],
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

    const response = await api()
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

describe("staging keys sent to the post routes", () => {
  const expiresAt = "2030-01-01T00:00:00.000Z";

  beforeEach(async () => {
    viewer = await createUser("author");
  });

  async function send(method: "POST" | "PUT", stagingKeys: unknown) {
    if (method === "POST") {
      return api()
        .post("/api/posts")
        .send({ ...input, expiresAt, stagingKeys });
    }
    const existing = await createPost(viewer);
    return api().put(`/api/posts/${existing.publicId}`).send({ stagingKeys });
  }

  describe.each(["POST", "PUT"] as const)("%s", (method) => {
    it.each([
      [["posts/x.webp"]],
      [["../x"]],
      [["thumbnails/x.webp"]],
      [["staging/messages/x.webp"]],
      [["staging/posts/../../posts/x.webp"]],
      [["staging/posts/ok.webp", "posts/x.webp"]],
      //* One more than UPLOAD_IMAGE_LIMIT
      [Array.from({ length: 6 }, (_, i) => `staging/posts/${i}.webp`)],
      //* Multipart-style bodies send the list JSON-encoded
      ['["posts/x.webp"]'],
    ])("refuses %j and stores nothing", async (stagingKeys) => {
      const response = await send(method, stagingKeys);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe("INVALID_REQUEST");
      expect(enqueuePostUploadImages).not.toHaveBeenCalled();
      const [images] = await dbPool.execute<RowDataPacket[]>(
        "SELECT id FROM images",
      );
      expect(images).toHaveLength(0);
    });

    it("queues the upload of a staged post image", async () => {
      const response = await send(method, ["staging/posts/chair.webp"]);

      expect(response.status).toBe(method === "POST" ? 201 : 200);
      expect(enqueuePostUploadImages).toHaveBeenCalledWith(
        expect.objectContaining({
          files: [
            expect.objectContaining({ stagingKey: "staging/posts/chair.webp" }),
          ],
        }),
      );
    });
  });

  it.each(["photo.jpg", "photo.jpg (1)", "photo.照片", "photo"])(
    "accepts the key it issued for the filename %j",
    async (filename) => {
      //* Signing needs a configured bucket, which the test database setup has not
      jest
        .spyOn(defaultImageStorage, "getPresignedUploadUrl")
        .mockResolvedValueOnce("https://s3.test/upload");
      const issued = await api()
        .post("/api/posts/presigned-urls")
        .send({ files: [{ filename, contentType: "image/jpeg", size: 1024 }] });
      expect(issued.status).toBe(200);

      const response = await send("POST", [issued.body.urls[0].stagingKey]);

      expect(response.status).toBe(201);
      expect(enqueuePostUploadImages).toHaveBeenCalledTimes(1);
    },
  );

  describe("signing an upload", () => {
    const presign = (size?: unknown) =>
      api()
        .post("/api/posts/presigned-urls")
        .send({
          files: [{ filename: "photo.jpg", contentType: "image/jpeg", size }],
        });
    let sign: jest.SpyInstance;
    beforeEach(() => {
      sign = jest
        .spyOn(defaultImageStorage, "getPresignedUploadUrl")
        .mockResolvedValue("https://s3.test/upload");
    });
    afterEach(() => sign.mockRestore());

    it("binds the URL to the declared size, up to 10 MB", async () => {
      const response = await presign(MAX_IMAGE_UPLOAD_BYTES);

      expect(response.status).toBe(200);
      expect(sign).toHaveBeenCalledWith(
        response.body.urls[0].stagingKey,
        "image/jpeg",
        300,
        MAX_IMAGE_UPLOAD_BYTES,
      );
    });

    it("refuses a photo over 10 MB with its own message", async () => {
      const response = await presign(MAX_IMAGE_UPLOAD_BYTES + 1);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        code: "IMAGE_TOO_LARGE",
        params: { maxMb: 10 },
      });
      expect(sign).not.toHaveBeenCalled();
    });

    it.each([undefined, 0, -1, 1.5, "1024"])(
      "refuses the size %j",
      async (size) => {
        const response = await presign(size);

        expect(response.status).toBe(400);
        expect(response.body.code).toBe("INVALID_REQUEST");
        expect(sign).not.toHaveBeenCalled();
      },
    );
  });
});

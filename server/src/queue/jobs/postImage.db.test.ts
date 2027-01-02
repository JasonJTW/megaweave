import type { Job } from "bullmq";
import dbPool from "../../utils/db";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import { createPost, createUser } from "../../testUtils/db/fixtures";
import { defaultImageStorage } from "../../storage/ImageStorage";
import { processPostUploadImages, PostUploadImageJobData } from "./postImage";
import { MAX_IMAGE_UPLOAD_BYTES } from "../concurrency";
import { processPostReconciliation } from "./postReconcile";

jest.mock("../queues", () => ({}));

jest.mock("../../storage/ImageStorage", () => ({
  defaultImageStorage: {
    getObjectSize: jest.fn(),
    getObjectBuffer: jest.fn(),
    upload: jest.fn(),
    delete: jest.fn(),
    exists: jest.fn(),
  },
}));

const storage = jest.mocked(defaultImageStorage);
const imageKey = "posts/image.webp";

function retryJob(postId: number): Job<PostUploadImageJobData> {
  return {
    data: {
      postId,
      reconcileAttempts: 1,
      files: [{ s3Key: imageKey, stagingKey: "staging/image" }],
    },
    log: jest.fn().mockResolvedValue(0),
  } as unknown as Job<PostUploadImageJobData>;
}

beforeEach(async () => {
  await resetDb();
  jest.resetAllMocks();
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  storage.getObjectBuffer.mockResolvedValue(Buffer.from("not-an-image"));
  storage.upload.mockResolvedValue({
    key: imageKey,
    url: "https://images.test/image.webp",
  });
  storage.delete.mockResolvedValue(undefined);
  storage.exists.mockResolvedValue(false);
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

it("does not upload an image removed while a reconciliation retry reads staging", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });
  storage.getObjectBuffer.mockImplementation(async () => {
    await dbPool.execute("DELETE FROM images WHERE post_id = ?", [post.id]);
    return Buffer.from("not-an-image");
  });

  await expect(
    processPostUploadImages(retryJob(post.id)),
  ).resolves.toBeUndefined();

  expect(storage.getObjectBuffer).toHaveBeenCalledWith(
    "staging/image",
    MAX_IMAGE_UPLOAD_BYTES,
  );
  expect(storage.upload).not.toHaveBeenCalled();
});

it("uploads and cleans staging for a retained image in a reconciliation retry", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });

  await processPostUploadImages(retryJob(post.id));

  expect(storage.upload).toHaveBeenCalledWith(
    Buffer.from("not-an-image"),
    "posts",
    "image.webp",
    "image/webp",
  );
  expect(storage.delete).toHaveBeenCalledWith(["staging/image"]);
});

it("does not upload a reconciliation retry after its post is soft-deleted", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });
  await dbPool.execute("UPDATE posts SET deleted_at = NOW() WHERE id = ?", [
    post.id,
  ]);

  await expect(
    processPostUploadImages(retryJob(post.id)),
  ).resolves.toBeUndefined();

  expect(storage.upload).not.toHaveBeenCalled();
});

it("does not upload a reconciliation retry for a key associated only with another post", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  await createPost(author, { imageKeys: [imageKey] });

  await expect(
    processPostUploadImages(retryJob(post.id)),
  ).resolves.toBeUndefined();

  expect(storage.upload).not.toHaveBeenCalled();
  expect(storage.delete).not.toHaveBeenCalledWith([imageKey]);
});

it("removes the uploaded object when an edit removes the image during upload", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });
  storage.upload.mockImplementation(async () => {
    await dbPool.execute("DELETE FROM images WHERE post_id = ?", [post.id]);
    return { key: imageKey, url: "https://images.test/image.webp" };
  });

  await processPostUploadImages(retryJob(post.id));

  expect(storage.upload).toHaveBeenCalledTimes(1);
  expect(storage.delete).toHaveBeenCalledWith([imageKey]);
  expect(storage.delete).toHaveBeenCalledWith(["staging/image"]);
});

it("retries failed orphan cleanup without uploading the removed image again", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });
  const job = retryJob(post.id);
  storage.upload.mockImplementation(async () => {
    await dbPool.execute("DELETE FROM images WHERE post_id = ?", [post.id]);
    return { key: imageKey, url: "https://images.test/image.webp" };
  });
  storage.exists.mockResolvedValueOnce(true).mockResolvedValue(false);

  await expect(processPostUploadImages(job)).rejects.toThrow(
    "Removed image still exists after cleanup",
  );
  await expect(processPostUploadImages(job)).resolves.toBeUndefined();

  expect(storage.upload).toHaveBeenCalledTimes(1);
  expect(storage.delete.mock.calls).toEqual([[[imageKey]], [[imageKey]]]);
});

it.each([
  ["recent", 1, 1, false],
  ["expired staging window", 21, 1, false],
  ["upload retry cap", 1, 3, false],
  ["deleted post", 1, 3, true],
] as const)(
  "recovers repeated orphan cleanup through reconciliation: %s",
  async (_scenario, hours, attempts, deleted) => {
    const author = await createUser("author");
    const post = await createPost(author, { imageKeys: [imageKey] });
    const job = retryJob(post.id);
    job.data.reconcileAttempts = attempts;
    job.name = "upload-images";
    job.timestamp = Date.now() - 60 * 60 * 1000;
    job.updateData = jest.fn(async (data: PostUploadImageJobData) => {
      job.data = data;
    });
    job.retry = jest.fn().mockResolvedValue(undefined);
    storage.upload.mockImplementation(async () => {
      await dbPool.execute("DELETE FROM images WHERE post_id = ?", [post.id]);
      return { key: imageKey, url: "https://images.test/image.webp" };
    });
    storage.exists
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    await expect(processPostUploadImages(job)).rejects.toThrow(
      "Removed image still exists",
    );

    job.timestamp = Date.now() - hours * 60 * 60 * 1000;
    if (deleted)
      await dbPool.execute("UPDATE posts SET deleted_at = NOW() WHERE id = ?", [
        post.id,
      ]);
    storage.getObjectBuffer.mockRejectedValue(new Error("staging expired"));
    const deps = {
      enqueueEmbedding: jest.fn(),
      getEmbeddingJob: jest.fn().mockResolvedValue(undefined),
      redis: {
        exists: jest.fn().mockResolvedValue(1),
        hSet: jest.fn(),
        del: jest.fn(),
        sendCommand: jest.fn(),
      },
      postImageQueue: { getFailed: jest.fn().mockResolvedValue([job]) },
    };

    for (let round = 0; round < 2; round++) {
      const counts = await processPostReconciliation(deps);
      expect(job.retry).toHaveBeenCalledTimes(round + 1);
      expect(counts.imageJobsRetried).toBe(1);
      expect(job.data).toEqual({
        postId: post.id,
        reconcileAttempts: attempts,
        files: [],
        cleanupFiles: [{ s3Key: imageKey, stagingKey: "staging/image" }],
      });
      if (round === 0) {
        await expect(processPostUploadImages(job)).rejects.toThrow(
          "Removed image still exists",
        );
      } else {
        await expect(processPostUploadImages(job)).resolves.toBeUndefined();
      }
    }
    expect(storage.getObjectBuffer).toHaveBeenCalledTimes(1);
    expect(storage.upload).toHaveBeenCalledTimes(1);
    expect(storage.delete.mock.calls).toEqual([
      [[imageKey]],
      [[imageKey]],
      [[imageKey]],
    ]);
  },
);

it("preserves another live post's image during persisted cleanup-only work", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  await createPost(author, { imageKeys: [imageKey] });
  const job = retryJob(post.id);
  job.data.cleanupFiles = job.data.files;
  job.data.files = [];

  await processPostUploadImages(job);

  expect(storage.upload).not.toHaveBeenCalled();
  expect(storage.getObjectBuffer).not.toHaveBeenCalled();
  expect(storage.delete).not.toHaveBeenCalled();
});

it("uploads retained images before failing a mixed job whose orphan cleanup fails", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });
  const job = retryJob(post.id);
  job.data.reconcileAttempts = 2;
  job.data.cleanupFiles = [
    { s3Key: "posts/removed.webp", stagingKey: "staging/removed" },
  ];
  storage.exists.mockResolvedValue(true);

  await expect(processPostUploadImages(job)).rejects.toThrow(
    "Removed image still exists",
  );

  expect(storage.upload).toHaveBeenCalledWith(
    Buffer.from("not-an-image"),
    "posts",
    "image.webp",
    "image/webp",
  );
  expect(storage.delete).toHaveBeenCalledWith(["staging/image"]);
});

it("still caps started upload executions at three after repeated requeue failures", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });
  const job = retryJob(post.id);
  delete job.data.reconcileAttempts;
  job.name = "upload-images";
  job.timestamp = Date.now() - 60 * 60 * 1000;
  job.updateData = jest.fn(async (data: PostUploadImageJobData) => {
    job.data = structuredClone(data);
  });
  job.retry = jest.fn().mockResolvedValue(undefined);
  for (let failure = 0; failure < 3; failure++) {
    jest
      .mocked(job.retry)
      .mockRejectedValueOnce(new Error("queue unavailable"));
  }
  storage.getObjectBuffer.mockRejectedValue(new Error("S3 unavailable"));
  const deps = {
    enqueueEmbedding: jest.fn(),
    getEmbeddingJob: jest.fn().mockResolvedValue(undefined),
    redis: {
      exists: jest.fn().mockResolvedValue(1),
      hSet: jest.fn(),
      del: jest.fn(),
      sendCommand: jest.fn(),
    },
    postImageQueue: { getFailed: jest.fn().mockResolvedValue([job]) },
  };
  for (let failure = 0; failure < 3; failure++) {
    await expect(processPostReconciliation(deps)).rejects.toThrow(
      "1 repair error",
    );
  }
  for (let started = 1; started <= 3; started++) {
    expect((await processPostReconciliation(deps)).imageJobsRetried).toBe(1);
    expect(job.data.reconcileAttempts).toBe(started);
    expect(job.data.reconcileAttemptPending).toBe(true);
    await expect(processPostUploadImages(job)).rejects.toThrow(
      "S3 unavailable",
    );
    expect(job.data.reconcileAttemptPending).toBeUndefined();
    expect(job.data.reconcileAttempts).toBe(started);
  }

  expect((await processPostReconciliation(deps)).imageJobsRetried).toBe(0);
  expect(job.retry).toHaveBeenCalledTimes(6);
  expect(storage.getObjectBuffer).toHaveBeenCalledTimes(3);
});

it("does no storage work until a reserved attempt is acknowledged", async () => {
  const job = retryJob(1);
  job.data.reconcileAttemptPending = true;
  job.updateData = jest.fn().mockRejectedValue(new Error("Redis unavailable"));

  await expect(processPostUploadImages(job)).rejects.toThrow(
    "Redis unavailable",
  );

  expect(job.data.reconcileAttemptPending).toBe(true);
  expect(storage.getObjectBuffer).not.toHaveBeenCalled();
  expect(storage.upload).not.toHaveBeenCalled();
  expect(storage.delete).not.toHaveBeenCalled();
});

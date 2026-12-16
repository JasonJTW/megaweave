import dbPool from "../../utils/db";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import {
  createOrg,
  createPost,
  createUnit,
  createUser,
} from "../../testUtils/db/fixtures";
import { processPostReconciliation } from "./postReconcile";
import { postImageQueue as defaultPostImageQueue } from "../queues";
import type { PostUploadImageJobData } from "./postImage";
import { loadPostVectorScope } from "../../services/postVectorScope";

jest.mock("../../services/postVectorScope", () => {
  const actual = jest.requireActual("../../services/postVectorScope");
  return {
    ...actual,
    loadPostVectorScope: jest.fn(actual.loadPostVectorScope),
  };
});

jest.mock("../queues", () => ({
  enqueuePostEmbedding: jest.fn(),
  postImageQueue: { getFailed: jest.fn().mockResolvedValue([]) },
}));

const getEmbeddingJob = jest.fn().mockResolvedValue(undefined);
const enqueueEmbedding = jest.fn().mockResolvedValue(undefined);
const redis = {
  sendCommand: jest.fn().mockResolvedValue(1),
  exists: jest.fn().mockResolvedValue(1),
  hSet: jest.fn().mockResolvedValue(1),
  del: jest.fn().mockResolvedValue(1),
};

beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  enqueueEmbedding.mockReset().mockResolvedValue(undefined);
  redis.sendCommand.mockReset().mockResolvedValue(1);
  redis.exists.mockResolvedValue(1);
  redis.hSet.mockReset().mockResolvedValue(1);
  redis.del.mockReset().mockResolvedValue(1);
  getEmbeddingJob.mockReset().mockResolvedValue(undefined);
  jest
    .mocked(defaultPostImageQueue.getFailed)
    .mockReset()
    .mockResolvedValue([]);
  jest
    .mocked(loadPostVectorScope)
    .mockImplementation(
      jest.requireActual("../../services/postVectorScope").loadPostVectorScope,
    );
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

function failedImageUpload(
  postId: number,
  overrides: Partial<PostUploadImageJobData> = {},
) {
  return {
    name: "upload-images",
    timestamp: Date.now() - 60 * 60 * 1000,
    data: {
      postId,
      files: [{ s3Key: "posts/image.webp", stagingKey: "staging/image" }],
      ...overrides,
    },
    updateData: jest.fn().mockResolvedValue(undefined),
    retry: jest.fn().mockResolvedValue(undefined),
  };
}

it("retries a recent failed image upload for an existing post", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: ["posts/image.webp"] });
  const job = failedImageUpload(post.id);
  job.retry.mockImplementation(async () => {
    expect(job.updateData).toHaveBeenCalledWith({
      ...job.data,
      reconcileAttempts: 1,
      reconcileAttemptPending: true,
    });
  });
  const postImageQueue = { getFailed: jest.fn().mockResolvedValue([job]) };
  const deps = { enqueueEmbedding, getEmbeddingJob, redis, postImageQueue };

  const counts = await processPostReconciliation(deps);

  expect(job.updateData).toHaveBeenCalledTimes(1);
  expect(job.retry).toHaveBeenCalledTimes(1);
  expect(defaultPostImageQueue.getFailed).not.toHaveBeenCalled();
  expect(counts).toEqual({
    embeddingsRequeued: 0,
    vectorsRestored: 0,
    imageJobsRetried: 1,
  });
});

it("recovers after repeated failed requeues without exhausting upload attempts", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: ["posts/image.webp"] });
  const job = failedImageUpload(post.id);
  job.updateData.mockImplementation(async (data: PostUploadImageJobData) => {
    job.data = structuredClone(data);
  });
  for (let failure = 0; failure < 3; failure++) {
    job.retry.mockRejectedValueOnce(new Error("queue unavailable"));
  }
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const deps = {
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
    postImageQueue: { getFailed: jest.fn().mockResolvedValue([job]) },
  };

  for (let failure = 0; failure < 3; failure++) {
    await expect(processPostReconciliation(deps)).rejects.toThrow(
      "1 repair error",
    );
  }
  const counts = await processPostReconciliation(deps);

  expect(job.retry).toHaveBeenCalledTimes(4);
  expect(counts.imageJobsRetried).toBe(1);
  expect(job.data.reconcileAttempts).toBe(1);
});

it.each([false, true])(
  "does not retry removed images (key belongs to another post: %s)",
  async (moved) => {
    const author = await createUser("author");
    const post = await createPost(author, { imageKeys: ["posts/image.webp"] });
    const job = failedImageUpload(post.id);
    await dbPool.execute("DELETE FROM images WHERE post_id = ?", [post.id]);
    if (moved) await createPost(author, { imageKeys: ["posts/image.webp"] });

    const counts = await processPostReconciliation({
      enqueueEmbedding,
      getEmbeddingJob,
      redis,
      postImageQueue: { getFailed: jest.fn().mockResolvedValue([job]) },
    });

    expect(job.updateData).not.toHaveBeenCalled();
    expect(job.retry).not.toHaveBeenCalled();
    expect(counts.imageJobsRetried).toBe(0);
  },
);

it("retries current images and preserves cleanup for a partially removed upload job", async () => {
  const author = await createUser("author");
  const post = await createPost(author, {
    imageKeys: ["posts/removed.webp", "posts/kept.webp"],
  });
  const kept = { s3Key: "posts/kept.webp", stagingKey: "staging/kept" };
  const job = failedImageUpload(post.id, {
    files: [
      { s3Key: "posts/removed.webp", stagingKey: "staging/removed" },
      kept,
    ],
    reconcileAttempts: 1,
  });
  await dbPool.execute("DELETE FROM images WHERE post_id = ? AND s3_key = ?", [
    post.id,
    "posts/removed.webp",
  ]);

  const counts = await processPostReconciliation({
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
    postImageQueue: { getFailed: jest.fn().mockResolvedValue([job]) },
  });

  expect(job.updateData).toHaveBeenCalledWith({
    ...job.data,
    files: [kept],
    cleanupFiles: [
      { s3Key: "posts/removed.webp", stagingKey: "staging/removed" },
    ],
    reconcileAttempts: 2,
    reconcileAttemptPending: true,
  });
  expect(job.retry).toHaveBeenCalledTimes(1);
  expect(counts.imageJobsRetried).toBe(1);
});

it("leaves expired, exhausted, non-upload and deleted-post image jobs alone", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: ["posts/image.webp"] });
  const deleted = await createPost(author);
  await dbPool.execute("UPDATE posts SET deleted_at = NOW() WHERE id = ?", [
    deleted.id,
  ]);
  const now = 1_800_000_000_000;
  jest.spyOn(Date, "now").mockReturnValue(now);
  const jobs = [
    { ...failedImageUpload(post.id), timestamp: now - 21 * 60 * 60 * 1000 },
    { ...failedImageUpload(post.id), timestamp: now - 20 * 60 * 60 * 1000 },
    failedImageUpload(post.id, { reconcileAttempts: 3 }),
    failedImageUpload(post.id, { reconcileAttempts: 4 }),
    {
      ...failedImageUpload(post.id),
      name: "delete-images",
      data: { s3Keys: ["posts/image.webp"] },
    },
    failedImageUpload(deleted.id),
    failedImageUpload(999_999),
  ];
  const postImageQueue = { getFailed: jest.fn().mockResolvedValue(jobs) };

  const counts = await processPostReconciliation({
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
    postImageQueue,
  });

  for (const job of jobs) {
    expect(job.updateData).not.toHaveBeenCalled();
    expect(job.retry).not.toHaveBeenCalled();
  }
  expect(counts.imageJobsRetried).toBe(0);
});

it.each([
  [1, 2],
  [2, 3],
])(
  "increments image retry count %i to %i and preserves the rest of the payload",
  async (attempts, expected) => {
    const author = await createUser("author");
    const post = await createPost(author, { imageKeys: ["posts/image.webp"] });
    await dbPool.execute("UPDATE posts SET status = 'inactive' WHERE id = ?", [
      post.id,
    ]);
    const now = 1_800_000_000_000;
    jest.spyOn(Date, "now").mockReturnValue(now);
    const job = failedImageUpload(post.id, { reconcileAttempts: attempts });
    job.timestamp = now - 20 * 60 * 60 * 1000 + 1;
    const postImageQueue = { getFailed: jest.fn().mockResolvedValue([job]) };

    const counts = await processPostReconciliation({
      enqueueEmbedding,
      getEmbeddingJob,
      redis,
      postImageQueue,
    });

    expect(job.updateData).toHaveBeenCalledWith({
      postId: post.id,
      files: [{ s3Key: "posts/image.webp", stagingKey: "staging/image" }],
      reconcileAttempts: expected,
      reconcileAttemptPending: true,
    });
    expect(job.retry).toHaveBeenCalledTimes(1);
    expect(counts.imageJobsRetried).toBe(1);
  },
);

it.each(["updateData", "retry"] as const)(
  "continues with later image jobs after a %s failure and reports the error",
  async (operation) => {
    const author = await createUser("author");
    const post = await createPost(author, { imageKeys: ["posts/image.webp"] });
    const broken = failedImageUpload(post.id);
    const healthy = failedImageUpload(post.id);
    broken[operation].mockRejectedValueOnce(new Error("queue unavailable"));
    const postImageQueue = {
      getFailed: jest.fn().mockResolvedValue([broken, healthy]),
    };
    jest.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      processPostReconciliation({
        enqueueEmbedding,
        getEmbeddingJob,
        redis,
        postImageQueue,
      }),
    ).rejects.toThrow("1 repair error");

    expect(broken.retry).toHaveBeenCalledTimes(operation === "retry" ? 1 : 0);
    expect(healthy.updateData).toHaveBeenCalledWith({
      ...healthy.data,
      reconcileAttempts: 1,
      reconcileAttemptPending: true,
    });
    expect(healthy.retry).toHaveBeenCalledTimes(1);
  },
);

it("reports a failed image queue scan after completing the other repair passes", async () => {
  const author = await createUser("author");
  await createPost(author);
  await dbPool.execute(
    "UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE",
  );
  const postImageQueue = {
    getFailed: jest.fn().mockRejectedValue(new Error("queue unavailable")),
  };
  jest.spyOn(console, "warn").mockImplementation(() => undefined);

  await expect(
    processPostReconciliation({
      enqueueEmbedding,
      getEmbeddingJob,
      redis,
      postImageQueue,
    }),
  ).rejects.toThrow("1 repair error");

  expect(enqueueEmbedding).toHaveBeenCalledTimes(1);
});

it("requeues only active, undeleted posts missing embeddings for over five minutes", async () => {
  const author = await createUser("author");
  const eligible = await createPost(author, {
    items: [{ title: "Desk", quantity: 2 }],
  });
  const recent = await createPost(author);
  const deleted = await createPost(author);
  const inactive = await createPost(author);
  const embedded = await createPost(author);
  await dbPool.execute(
    "UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE",
  );
  await dbPool.execute(
    "UPDATE posts SET created_at = NOW() - INTERVAL 1 MINUTE WHERE id = ?",
    [recent.id],
  );
  await dbPool.execute("UPDATE posts SET deleted_at = NOW() WHERE id = ?", [
    deleted.id,
  ]);
  await dbPool.execute("UPDATE posts SET status = 'inactive' WHERE id = ?", [
    inactive.id,
  ]);
  await dbPool.execute(
    "UPDATE posts SET embedding = '[0.25, -0.5]' WHERE id = ?",
    [embedded.id],
  );

  const counts = await processPostReconciliation({
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
  });

  expect(enqueueEmbedding).toHaveBeenCalledTimes(1);
  expect(defaultPostImageQueue.getFailed).toHaveBeenCalledTimes(1);
  expect(enqueueEmbedding).toHaveBeenCalledWith(
    {
      postId: eligible.id,
      post: {
        title: "share post",
        content: "",
        type: "share",
        categoryId: 1,
        conditionLevel: 3,
        tags: null,
        items: [{ title: "Desk", quantity: 2 }],
        city: null,
        province: null,
      },
    },
    {
      jobId: `reconcile-embedding-${eligible.id}`,
      backoff: { type: "exponential", delay: 60_000 },
    },
  );
  expect(counts).toEqual({
    embeddingsRequeued: 1,
    vectorsRestored: 0,
    imageJobsRetried: 0,
  });
});

it("limits missing embeddings to the oldest 100 posts, including internal organisation posts", async () => {
  const author = await createUser("author");
  const org = await createOrg("School");
  const unitId = await createUnit(org, "Library");
  const ids: number[] = [];
  for (let i = 0; i < 150; i++) {
    const post = await createPost(
      author,
      i === 149
        ? {
            org: { orgId: org.id, unitId },
            audienceTier: "internal",
          }
        : {},
    );
    ids.push(post.id);
    await dbPool.execute(
      "UPDATE posts SET created_at = NOW() - INTERVAL ? MINUTE WHERE id = ?",
      [10 + i, post.id],
    );
  }

  const counts = await processPostReconciliation({
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
  });

  expect(enqueueEmbedding.mock.calls.map(([data]) => data.postId)).toEqual(
    ids.slice(50).reverse(),
  );
  expect(enqueueEmbedding).toHaveBeenCalledTimes(100);
  expect(enqueueEmbedding).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ postId: ids[149] }),
    {
      jobId: `reconcile-embedding-${ids[149]}`,
      backoff: { type: "exponential", delay: 60_000 },
    },
  );
  expect(counts).toEqual({
    embeddingsRequeued: 100,
    vectorsRestored: 0,
    imageJobsRetried: 0,
  });
});

it("restores only missing, undeleted vector hashes with the stored vector and scope", async () => {
  const author = await createUser("author");
  const personal = await createPost(author, { type: "wish" });
  const org = await createOrg("School");
  const unitId = await createUnit(org, "Library");
  const internal = await createPost(author, {
    org: { orgId: org.id, unitId },
    audienceTier: "internal",
  });
  const present = await createPost(author);
  const deleted = await createPost(author);
  await dbPool.execute("UPDATE posts SET embedding = '[0.25, -0.5, 1]'");
  await dbPool.execute("UPDATE posts SET deleted_at = NOW() WHERE id = ?", [
    deleted.id,
  ]);
  redis.exists.mockImplementation(async (key: string) =>
    key === `post:${present.id}` ? 1 : 0,
  );

  const counts = await processPostReconciliation({
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
  });

  expect(redis.sendCommand).toHaveBeenCalledTimes(2);
  expect(redis.sendCommand).toHaveBeenCalledWith([
    "EVAL",
    expect.any(String),
    "1",
    `post:${personal.id}`,
    "v",
    expect.any(Buffer),
    "post_id",
    String(personal.id),
    "status",
    "wish",
    "scope",
    "public",
  ]);
  expect(redis.sendCommand).toHaveBeenCalledWith([
    "EVAL",
    expect.any(String),
    "1",
    `post:${internal.id}`,
    "v",
    expect.any(Buffer),
    "post_id",
    String(internal.id),
    "status",
    "share",
    "scope",
    `org:${org.id}:internal`,
  ]);
  for (const [args] of redis.sendCommand.mock.calls) {
    const vector = args[5] as Buffer;
    expect([
      vector.readFloatLE(0),
      vector.readFloatLE(4),
      vector.readFloatLE(8),
    ]).toEqual([0.25, -0.5, 1]);
  }
  expect(redis.exists).not.toHaveBeenCalledWith(`post:${deleted.id}`);
  expect(counts).toEqual({
    embeddingsRequeued: 0,
    vectorsRestored: 2,
    imageJobsRetried: 0,
  });
});

it("continues restoring vectors beyond the first 500 posts", async () => {
  const author = await createUser("author");
  const ids: number[] = [];
  for (let i = 0; i < 501; i++) {
    ids.push((await createPost(author)).id);
  }
  await dbPool.execute("UPDATE posts SET embedding = '[0.25, -0.5, 1]'");
  redis.exists.mockImplementation(async (key: string) =>
    key === `post:${ids[500]}` ? 0 : 1,
  );

  const counts = await processPostReconciliation({
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
  });

  expect(redis.exists).toHaveBeenCalledTimes(501);
  expect(redis.sendCommand).toHaveBeenCalledTimes(1);
  expect(redis.sendCommand).toHaveBeenCalledWith([
    "EVAL",
    expect.any(String),
    "1",
    `post:${ids[500]}`,
    "v",
    expect.any(Buffer),
    "post_id",
    String(ids[500]),
    "status",
    "share",
    "scope",
    "public",
  ]);
  expect(counts).toEqual({
    embeddingsRequeued: 0,
    vectorsRestored: 1,
    imageJobsRetried: 0,
  });
});

it("skips 100 cooling-down failures and requeues newer eligible posts without using their budget", async () => {
  const author = await createUser("author");
  const ids: number[] = [];
  for (let i = 0; i < 150; i++) ids.push((await createPost(author)).id);
  await dbPool.execute(
    "UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE",
  );
  const remove = jest.fn();
  getEmbeddingJob.mockImplementation(async (jobId: string) =>
    ids.slice(0, 100).some((id) => jobId === `reconcile-embedding-${id}`)
      ? {
          getState: async () => "failed",
          finishedOn: Date.now() - 60 * 60 * 1000,
          remove,
        }
      : undefined,
  );

  const counts = await processPostReconciliation({
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
  });

  expect(enqueueEmbedding.mock.calls.map(([data]) => data.postId)).toEqual(
    ids.slice(100),
  );
  expect(counts.embeddingsRequeued).toBe(50);
  expect(remove).not.toHaveBeenCalled();
});

it.each([
  ["failed", 24 * 60 * 60 * 1000 - 1, false],
  ["failed", 24 * 60 * 60 * 1000, true],
  ["failed", 25 * 60 * 60 * 1000, true],
  ["failed", undefined, false],
  ["completed", 0, true],
  ["waiting", 0, false],
  ["delayed", 0, false],
  ["active", 0, false],
])(
  "handles a %s job finished %s milliseconds ago (retry: %s)",
  async (state, age, retry) => {
    const author = await createUser("author");
    const post = await createPost(author);
    await dbPool.execute(
      "UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE",
    );
    const now = 1_800_000_000_000;
    jest.spyOn(Date, "now").mockReturnValue(now);
    const remove = jest.fn().mockResolvedValue(undefined);
    getEmbeddingJob.mockResolvedValue({
      getState: async () => state,
      finishedOn: age === undefined ? undefined : now - age,
      remove,
    });
    enqueueEmbedding.mockImplementation(async () => {
      expect(remove).toHaveBeenCalledTimes(1);
    });

    const counts = await processPostReconciliation({
      enqueueEmbedding,
      getEmbeddingJob,
      redis,
    });

    expect(getEmbeddingJob).toHaveBeenCalledWith(
      `reconcile-embedding-${post.id}`,
    );
    expect(remove).toHaveBeenCalledTimes(retry ? 1 : 0);
    expect(enqueueEmbedding).toHaveBeenCalledTimes(retry ? 1 : 0);
    expect(counts.embeddingsRequeued).toBe(retry ? 1 : 0);
  },
);

it.each(["delete", "change tier"])(
  "revalidates a vector when another writer commits a %s during restoration",
  async (change) => {
    const author = await createUser("author");
    const org = await createOrg("School");
    const unitId = await createUnit(org, "Library");
    const post = await createPost(author, {
      org: { orgId: org.id, unitId },
      audienceTier: "public",
    });
    await dbPool.execute(
      "UPDATE posts SET embedding = '[0.25, -0.5, 1]' WHERE id = ?",
      [post.id],
    );
    const hashes = new Map<string, { scope?: string; v?: Buffer }>();
    redis.exists.mockImplementation(async (key: string) =>
      hashes.has(key) ? 1 : 0,
    );
    redis.exists.mockImplementation(async (key: string) => {
      // A competing writer commits after the batch scan, before restoration takes its row lock.
      await dbPool.execute(
        change === "delete"
          ? "UPDATE posts SET deleted_at = NOW() WHERE id = ?"
          : "UPDATE posts SET audience_tier = 'internal' WHERE id = ?",
        [post.id],
      );
      return hashes.has(key) ? 1 : 0;
    });
    redis.sendCommand.mockImplementation(async (args: (string | Buffer)[]) => {
      hashes.set(String(args[3]), {
        v: args[5] as Buffer,
        scope: String(args[11]),
      });
      return 1;
    });
    redis.hSet.mockImplementation(
      async (key: string, fields: { scope?: string; v?: Buffer }) => {
        hashes.set(key, { ...hashes.get(key), ...fields });
        return 1;
      },
    );
    redis.del.mockImplementation(async (key: string) =>
      hashes.delete(key) ? 1 : 0,
    );

    const counts = await processPostReconciliation({
      enqueueEmbedding,
      getEmbeddingJob,
      redis,
    });

    if (change === "delete") expect(hashes.has(`post:${post.id}`)).toBe(false);
    else
      expect(hashes.get(`post:${post.id}`)?.scope).toBe(
        `org:${org.id}:internal`,
      );
    expect(counts).toEqual({
      embeddingsRequeued: 0,
      vectorsRestored: change === "delete" ? 0 : 1,
      imageJobsRetried: 0,
    });
  },
);

it("retries a retained failure on a later pass only after its 24-hour cooldown", async () => {
  const author = await createUser("author");
  await createPost(author);
  await dbPool.execute(
    "UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE",
  );
  const finishedOn = 1_800_000_000_000;
  const clock = jest
    .spyOn(Date, "now")
    .mockReturnValue(finishedOn + 15 * 60 * 1000);
  const remove = jest.fn().mockResolvedValue(undefined);
  getEmbeddingJob.mockResolvedValue({
    getState: async () => "failed",
    finishedOn,
    remove,
  });

  expect(
    await processPostReconciliation({
      enqueueEmbedding,
      getEmbeddingJob,
      redis,
    }),
  ).toEqual({ embeddingsRequeued: 0, vectorsRestored: 0, imageJobsRetried: 0 });
  expect(remove).not.toHaveBeenCalled();
  expect(enqueueEmbedding).not.toHaveBeenCalled();

  clock.mockReturnValue(finishedOn + 24 * 60 * 60 * 1000);
  expect(
    await processPostReconciliation({
      enqueueEmbedding,
      getEmbeddingJob,
      redis,
    }),
  ).toEqual({ embeddingsRequeued: 1, vectorsRestored: 0, imageJobsRetried: 0 });
  expect(remove).toHaveBeenCalledTimes(1);
  expect(enqueueEmbedding).toHaveBeenCalledTimes(1);
});

it("does not overwrite a newer vector written after the missing-hash check", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  await dbPool.execute(
    "UPDATE posts SET embedding = '[0.25, -0.5, 1]' WHERE id = ?",
    [post.id],
  );
  const fresh = Buffer.from(new Float32Array([1, 0, 0]).buffer);
  const hashes = new Map<string, { v?: Buffer }>();
  redis.exists.mockImplementation(async (key: string) => {
    // The embedding worker wins after EXISTS observed the missing hash.
    hashes.set(key, { v: fresh });
    return 0;
  });
  redis.hSet.mockImplementation(async (key: string, fields: { v?: Buffer }) => {
    hashes.set(key, fields);
    return 1;
  });
  // Atomic create-if-absent observes the embedding worker's existing hash.
  redis.sendCommand.mockResolvedValue(0);

  const counts = await processPostReconciliation({
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
  });

  expect(hashes.get(`post:${post.id}`)?.v).toEqual(fresh);
  expect(counts.vectorsRestored).toBe(0);
  expect(redis.hSet).not.toHaveBeenCalled();
});

it("preserves a downgrade between scope revalidation and its Redis write", async () => {
  const author = await createUser("author");
  const org = await createOrg("School");
  const unitId = await createUnit(org, "Library");
  const post = await createPost(author, {
    org: { orgId: org.id, unitId },
    audienceTier: "internal",
  });
  await dbPool.execute(
    "UPDATE posts SET embedding = '[0.25, -0.5, 1]' WHERE id = ?",
    [post.id],
  );
  let scope = `org:${org.id}:internal`;
  let blocked = false;
  const updater = await dbPool.getConnection();
  try {
    // Bound the real lock wait; production's competing update resumes after commit.
    await updater.execute("SET SESSION innodb_lock_wait_timeout = 1");
    redis.exists.mockImplementation(async () => {
      await dbPool.execute(
        "UPDATE posts SET audience_tier = 'public' WHERE id = ?",
        [post.id],
      );
      return 0;
    });
    redis.sendCommand.mockImplementation(async (args: (string | Buffer)[]) => {
      try {
        await updater.execute(
          "UPDATE posts SET audience_tier = 'internal' WHERE id = ?",
          [post.id],
        );
        scope = `org:${org.id}:internal`;
      } catch (error) {
        if ((error as { code?: string }).code !== "ER_LOCK_WAIT_TIMEOUT")
          throw error;
        blocked = true;
      }
      scope = String(args[11]);
      return 1;
    });
    await processPostReconciliation({
      enqueueEmbedding,
      getEmbeddingJob,
      redis,
    });
    if (blocked) {
      await updater.execute(
        "UPDATE posts SET audience_tier = 'internal' WHERE id = ?",
        [post.id],
      );
      scope = `org:${org.id}:internal`;
    }
    expect(scope).toBe(`org:${org.id}:internal`);
    expect(blocked).toBe(true);
  } finally {
    await updater.execute("SET SESSION innodb_lock_wait_timeout = DEFAULT");
    updater.release();
  }
});

it("removes a restored vector after a failed scope read and retries the current tier", async () => {
  const author = await createUser("author");
  const org = await createOrg("School");
  const unitId = await createUnit(org, "Library");
  const post = await createPost(author, {
    org: { orgId: org.id, unitId },
    audienceTier: "public",
  });
  await dbPool.execute(
    "UPDATE posts SET embedding = '[0.25, -0.5, 1]' WHERE id = ?",
    [post.id],
  );
  const hashes = new Map<string, string>();
  redis.exists.mockImplementation(async (key: string) => {
    await dbPool.execute(
      "UPDATE posts SET audience_tier = 'internal' WHERE id = ?",
      [post.id],
    );
    jest
      .mocked(loadPostVectorScope)
      .mockRejectedValueOnce(new Error("scope read unavailable"));
    return hashes.has(key) ? 1 : 0;
  });
  redis.sendCommand.mockImplementation(async (args: (string | Buffer)[]) => {
    if (String(args[1]).includes("HGET"))
      return hashes.delete(String(args[3])) ? 1 : 0;
    hashes.set(String(args[3]), String(args[11]));
    return 1;
  });
  redis.hSet.mockImplementation(
    async (key: string, fields: { scope: string }) => {
      hashes.set(key, fields.scope);
      return 1;
    },
  );
  redis.del.mockImplementation(async (key: string) =>
    hashes.delete(key) ? 1 : 0,
  );
  jest.spyOn(console, "warn").mockImplementation(() => undefined);

  await expect(
    processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis }),
  ).rejects.toThrow();
  expect(hashes.has(`post:${post.id}`)).toBe(false);
  redis.exists.mockImplementation(async (key: string) =>
    hashes.has(key) ? 1 : 0,
  );

  await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis });
  expect(hashes.get(`post:${post.id}`)).toBe(`org:${org.id}:internal`);
});

it("continues both passes after individual embedding and vector failures, then reports failure", async () => {
  const author = await createUser("author");
  const embeddingFailure = await createPost(author);
  const embeddingSuccess = await createPost(author);
  const vectorFailure = await createPost(author);
  const vectorSuccess = await createPost(author);
  await dbPool.execute(
    "UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE",
  );
  await dbPool.execute(
    "UPDATE posts SET embedding = '[0.25, -0.5, 1]' WHERE id IN (?, ?)",
    [vectorFailure.id, vectorSuccess.id],
  );
  getEmbeddingJob.mockRejectedValueOnce(new Error("queue unavailable"));
  redis.exists.mockResolvedValue(0);
  redis.sendCommand.mockRejectedValueOnce(new Error("vector unavailable"));
  jest.spyOn(console, "warn").mockImplementation(() => undefined);

  await expect(
    processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis }),
  ).rejects.toThrow();

  expect(getEmbeddingJob).toHaveBeenCalledWith(
    `reconcile-embedding-${embeddingFailure.id}`,
  );
  expect(enqueueEmbedding).toHaveBeenCalledWith(
    expect.objectContaining({ postId: embeddingSuccess.id }),
    expect.anything(),
  );
  expect(redis.sendCommand).toHaveBeenCalledTimes(2);
  expect(redis.sendCommand).toHaveBeenLastCalledWith(
    expect.arrayContaining([`post:${vectorSuccess.id}`]),
  );
});

it("preserves a newer embedding writer when a restored vector's scope check fails", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  await dbPool.execute(
    "UPDATE posts SET embedding = '[0.25, -0.5, 1]' WHERE id = ?",
    [post.id],
  );
  const fresh = Buffer.from(new Float32Array([1, 0, 0]).buffer);
  let vector: Buffer | undefined;
  redis.exists.mockResolvedValue(0);
  redis.sendCommand.mockImplementation(async (args: (string | Buffer)[]) => {
    if (String(args[1]).includes("HGET")) {
      // Model compare-and-delete using the exact binary bytes supplied to Redis.
      if (vector?.equals(args[5] as Buffer)) vector = undefined;
    } else {
      vector = args[5] as Buffer;
    }
    return 1;
  });
  jest.mocked(loadPostVectorScope).mockImplementationOnce(async () => {
    vector = fresh;
    throw new Error(
      "scope query failed after embedding writer replaced the hash",
    );
  });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);

  await expect(
    processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis }),
  ).rejects.toThrow("1 repair error");

  expect(vector).toEqual(fresh);
  expect(redis.sendCommand).toHaveBeenCalledTimes(2);
});

it("reloads the latest stored embedding after the batch scan", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  await dbPool.execute(
    "UPDATE posts SET embedding = '[0.25, -0.5, 1]' WHERE id = ?",
    [post.id],
  );
  redis.exists.mockImplementation(async () => {
    await dbPool.execute(
      "UPDATE posts SET embedding = '[1, 0, 0]' WHERE id = ?",
      [post.id],
    );
    return 0;
  });

  await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis });

  const vector = redis.sendCommand.mock.calls[0][0][5] as Buffer;
  expect([
    vector.readFloatLE(0),
    vector.readFloatLE(4),
    vector.readFloatLE(8),
  ]).toEqual([1, 0, 0]);
});

it("cleans up a failed restoration before a concurrent delete commits and stays absent on retry", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  await dbPool.execute(
    "UPDATE posts SET embedding = '[0.25, -0.5, 1]' WHERE id = ?",
    [post.id],
  );
  let present = false;
  let deletion: Promise<unknown> | undefined;
  redis.exists.mockImplementation(async () => (present ? 1 : 0));
  redis.sendCommand.mockImplementation(async (args: (string | Buffer)[]) => {
    present = !String(args[1]).includes("HGET");
    return 1;
  });
  jest.mocked(loadPostVectorScope).mockImplementationOnce(async () => {
    // The delete waits for restoration's lock, then commits as that transaction rolls back.
    deletion = dbPool.execute(
      "UPDATE posts SET deleted_at = NOW() WHERE id = ?",
      [post.id],
    );
    throw new Error("scope query failed while delete waits");
  });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);

  await expect(
    processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis }),
  ).rejects.toThrow("1 repair error");
  await deletion;
  expect(present).toBe(false);

  expect(
    await processPostReconciliation({
      enqueueEmbedding,
      getEmbeddingJob,
      redis,
    }),
  ).toEqual({ embeddingsRequeued: 0, vectorsRestored: 0, imageJobsRetried: 0 });
  expect(present).toBe(false);
});

it("counts only successful enqueues toward the 100-post budget after an enqueue failure", async () => {
  const author = await createUser("author");
  const ids: number[] = [];
  for (let i = 0; i < 150; i++) ids.push((await createPost(author)).id);
  await dbPool.execute(
    "UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE",
  );
  enqueueEmbedding.mockRejectedValueOnce(new Error("enqueue unavailable"));
  jest.spyOn(console, "warn").mockImplementation(() => undefined);

  await expect(
    processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis }),
  ).rejects.toThrow("1 repair error");

  expect(enqueueEmbedding.mock.calls.map(([data]) => data.postId)).toEqual(
    ids.slice(0, 101),
  );
});

it("retires terminal jobs only for posts admitted within the remaining enqueue budget", async () => {
  const author = await createUser("author");
  const ids: number[] = [];
  for (let i = 0; i < 150; i++) ids.push((await createPost(author)).id);
  await dbPool.execute(
    "UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE",
  );
  const removals = new Map(
    ids.slice(100).map((id) => [id, jest.fn().mockResolvedValue(undefined)]),
  );
  getEmbeddingJob.mockImplementation(async (jobId: string) => {
    const id = Number(jobId.replace("reconcile-embedding-", ""));
    if (id === ids[99]) return { getState: async () => "waiting" };
    const remove = removals.get(id);
    return remove ? { getState: async () => "completed", remove } : undefined;
  });

  const counts = await processPostReconciliation({
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
  });

  expect(counts.embeddingsRequeued).toBe(100);
  expect(enqueueEmbedding.mock.calls.map(([data]) => data.postId)).toEqual([
    ...ids.slice(0, 99),
    ids[100],
  ]);
  expect(removals.get(ids[100])).toHaveBeenCalledTimes(1);
  for (const id of ids.slice(101))
    expect(removals.get(id)).not.toHaveBeenCalled();
});

it("releases an unstarted reservation when only removed-image cleanup remains", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  const job = failedImageUpload(post.id, {
    reconcileAttempts: 3,
    reconcileAttemptPending: true,
  });

  const counts = await processPostReconciliation({
    enqueueEmbedding,
    getEmbeddingJob,
    redis,
    postImageQueue: { getFailed: jest.fn().mockResolvedValue([job]) },
  });

  expect(counts.imageJobsRetried).toBe(1);
  expect(job.updateData).toHaveBeenCalledWith({
    postId: post.id,
    files: [],
    cleanupFiles: [{ s3Key: "posts/image.webp", stagingKey: "staging/image" }],
    reconcileAttempts: 2,
  });
});

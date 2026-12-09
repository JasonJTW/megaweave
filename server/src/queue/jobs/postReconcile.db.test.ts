import dbPool from "../../utils/db";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import { createOrg, createPost, createUnit, createUser } from "../../testUtils/db/fixtures";
import { processPostReconciliation } from "./postReconcile";

jest.mock("../queues", () => ({ enqueuePostEmbedding: jest.fn() }));

const getEmbeddingJob = jest.fn().mockResolvedValue(undefined);
const enqueueEmbedding = jest.fn().mockResolvedValue(undefined);
const redis = {
  exists: jest.fn().mockResolvedValue(1),
  hSet: jest.fn().mockResolvedValue(1),
  del: jest.fn().mockResolvedValue(1),
};

beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  enqueueEmbedding.mockReset().mockResolvedValue(undefined);
  redis.exists.mockResolvedValue(1);
  redis.hSet.mockReset().mockResolvedValue(1);
  redis.del.mockReset().mockResolvedValue(1);
  getEmbeddingJob.mockReset().mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

it("requeues only active, undeleted posts missing embeddings for over five minutes", async () => {
  const author = await createUser("author");
  const eligible = await createPost(author, { items: [{ title: "Desk", quantity: 2 }] });
  const recent = await createPost(author);
  const deleted = await createPost(author);
  const inactive = await createPost(author);
  const embedded = await createPost(author);
  await dbPool.execute("UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE");
  await dbPool.execute("UPDATE posts SET created_at = NOW() - INTERVAL 1 MINUTE WHERE id = ?", [recent.id]);
  await dbPool.execute("UPDATE posts SET deleted_at = NOW() WHERE id = ?", [deleted.id]);
  await dbPool.execute("UPDATE posts SET status = 'inactive' WHERE id = ?", [inactive.id]);
  await dbPool.execute("UPDATE posts SET embedding = '[0.25, -0.5]' WHERE id = ?", [embedded.id]);

  const counts = await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis });

  expect(enqueueEmbedding).toHaveBeenCalledTimes(1);
  expect(enqueueEmbedding).toHaveBeenCalledWith({
    postId: eligible.id,
    post: {
      title: "share post", content: "", type: "share", categoryId: 1,
      conditionLevel: 3, tags: null, items: [{ title: "Desk", quantity: 2 }],
      city: null, province: null,
    },
  }, { jobId: `reconcile-embedding-${eligible.id}`, backoff: { type: "exponential", delay: 60_000 } });
  expect(counts).toEqual({ embeddingsRequeued: 1, vectorsRestored: 0 });
});

it("limits missing embeddings to the oldest 100 posts, including internal organisation posts", async () => {
  const author = await createUser("author");
  const org = await createOrg("School");
  const unitId = await createUnit(org, "Library");
  const ids: number[] = [];
  for (let i = 0; i < 150; i++) {
    const post = await createPost(author, i === 149 ? {
      org: { orgId: org.id, unitId }, audienceTier: "internal",
    } : {});
    ids.push(post.id);
    await dbPool.execute("UPDATE posts SET created_at = NOW() - INTERVAL ? MINUTE WHERE id = ?", [10 + i, post.id]);
  }

  const counts = await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis });

  expect(enqueueEmbedding.mock.calls.map(([data]) => data.postId)).toEqual(ids.slice(50).reverse());
  expect(enqueueEmbedding).toHaveBeenCalledTimes(100);
  expect(enqueueEmbedding).toHaveBeenNthCalledWith(1, expect.objectContaining({ postId: ids[149] }), {
    jobId: `reconcile-embedding-${ids[149]}`,
    backoff: { type: "exponential", delay: 60_000 },
  });
  expect(counts).toEqual({ embeddingsRequeued: 100, vectorsRestored: 0 });
});

it("restores only missing, undeleted vector hashes with the stored vector and scope", async () => {
  const author = await createUser("author");
  const personal = await createPost(author, { type: "wish" });
  const org = await createOrg("School");
  const unitId = await createUnit(org, "Library");
  const internal = await createPost(author, { org: { orgId: org.id, unitId }, audienceTier: "internal" });
  const present = await createPost(author);
  const deleted = await createPost(author);
  await dbPool.execute("UPDATE posts SET embedding = '[0.25, -0.5, 1]'");
  await dbPool.execute("UPDATE posts SET deleted_at = NOW() WHERE id = ?", [deleted.id]);
  redis.exists.mockImplementation(async (key: string) => key === `post:${present.id}` ? 1 : 0);

  const counts = await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis });

  expect(redis.hSet).toHaveBeenCalledTimes(2);
  expect(redis.hSet).toHaveBeenCalledWith(`post:${personal.id}`, {
    v: expect.any(Buffer), post_id: personal.id, status: "wish", scope: "public",
  });
  expect(redis.hSet).toHaveBeenCalledWith(`post:${internal.id}`, {
    v: expect.any(Buffer), post_id: internal.id, status: "share", scope: `org:${org.id}:internal`,
  });
  for (const [, fields] of redis.hSet.mock.calls) {
    const vector = fields.v as Buffer;
    expect([vector.readFloatLE(0), vector.readFloatLE(4), vector.readFloatLE(8)]).toEqual([0.25, -0.5, 1]);
  }
  expect(redis.exists).not.toHaveBeenCalledWith(`post:${deleted.id}`);
  expect(counts).toEqual({ embeddingsRequeued: 0, vectorsRestored: 2 });
});


it("continues restoring vectors beyond the first 500 posts", async () => {
  const author = await createUser("author");
  const ids: number[] = [];
  for (let i = 0; i < 501; i++) {
    ids.push((await createPost(author)).id);
  }
  await dbPool.execute("UPDATE posts SET embedding = '[0.25, -0.5, 1]'");
  redis.exists.mockImplementation(async (key: string) => key === `post:${ids[500]}` ? 0 : 1);

  const counts = await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis });

  expect(redis.exists).toHaveBeenCalledTimes(501);
  expect(redis.hSet).toHaveBeenCalledTimes(1);
  expect(redis.hSet).toHaveBeenCalledWith(`post:${ids[500]}`, {
    v: expect.any(Buffer), post_id: ids[500], status: "share", scope: "public",
  });
  expect(counts).toEqual({ embeddingsRequeued: 0, vectorsRestored: 1 });
});

it("skips 100 cooling-down failures and requeues newer eligible posts without using their budget", async () => {
  const author = await createUser("author");
  const ids: number[] = [];
  for (let i = 0; i < 150; i++) ids.push((await createPost(author)).id);
  await dbPool.execute("UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE");
  const remove = jest.fn();
  getEmbeddingJob.mockImplementation(async (jobId: string) =>
    ids.slice(0, 100).some((id) => jobId === `reconcile-embedding-${id}`)
      ? { getState: async () => "failed", finishedOn: Date.now() - 60 * 60 * 1000, remove }
      : undefined,
  );

  const counts = await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis });

  expect(enqueueEmbedding.mock.calls.map(([data]) => data.postId)).toEqual(ids.slice(100));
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
])("handles a %s job finished %s milliseconds ago (retry: %s)", async (state, age, retry) => {
  const author = await createUser("author");
  const post = await createPost(author);
  await dbPool.execute("UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE");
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

  const counts = await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis });

  expect(getEmbeddingJob).toHaveBeenCalledWith(`reconcile-embedding-${post.id}`);
  expect(remove).toHaveBeenCalledTimes(retry ? 1 : 0);
  expect(enqueueEmbedding).toHaveBeenCalledTimes(retry ? 1 : 0);
  expect(counts.embeddingsRequeued).toBe(retry ? 1 : 0);
});

it.each(["delete", "change tier"])("revalidates a vector when another writer commits a %s during restoration", async (change) => {
  const author = await createUser("author");
  const org = await createOrg("School");
  const unitId = await createUnit(org, "Library");
  const post = await createPost(author, { org: { orgId: org.id, unitId }, audienceTier: "public" });
  await dbPool.execute("UPDATE posts SET embedding = '[0.25, -0.5, 1]' WHERE id = ?", [post.id]);
  const hashes = new Map<string, { scope?: string; v?: Buffer }>();
  redis.exists.mockImplementation(async (key: string) => hashes.has(key) ? 1 : 0);
  redis.hSet.mockImplementation(async (key: string, fields: { scope?: string; v?: Buffer }) => {
    // Both competing writers commit MySQL first. With no hash yet, their Redis step does nothing.
    if (fields.v) {
      await dbPool.execute(change === "delete"
        ? "UPDATE posts SET deleted_at = NOW() WHERE id = ?"
        : "UPDATE posts SET audience_tier = 'internal' WHERE id = ?", [post.id]);
    }
    hashes.set(key, { ...hashes.get(key), ...fields });
    return 1;
  });
  redis.del.mockImplementation(async (key: string) => hashes.delete(key) ? 1 : 0);

  const counts = await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis });

  if (change === "delete") expect(hashes.has(`post:${post.id}`)).toBe(false);
  else expect(hashes.get(`post:${post.id}`)?.scope).toBe(`org:${org.id}:internal`);
  expect(counts).toEqual({ embeddingsRequeued: 0, vectorsRestored: 1 });
});

it("retries a retained failure on a later pass only after its 24-hour cooldown", async () => {
  const author = await createUser("author");
  await createPost(author);
  await dbPool.execute("UPDATE posts SET created_at = NOW() - INTERVAL 10 MINUTE");
  const finishedOn = 1_800_000_000_000;
  const clock = jest.spyOn(Date, "now").mockReturnValue(finishedOn + 15 * 60 * 1000);
  const remove = jest.fn().mockResolvedValue(undefined);
  getEmbeddingJob.mockResolvedValue({ getState: async () => "failed", finishedOn, remove });

  expect(await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis }))
    .toEqual({ embeddingsRequeued: 0, vectorsRestored: 0 });
  expect(remove).not.toHaveBeenCalled();
  expect(enqueueEmbedding).not.toHaveBeenCalled();

  clock.mockReturnValue(finishedOn + 24 * 60 * 60 * 1000);
  expect(await processPostReconciliation({ enqueueEmbedding, getEmbeddingJob, redis }))
    .toEqual({ embeddingsRequeued: 1, vectorsRestored: 0 });
  expect(remove).toHaveBeenCalledTimes(1);
  expect(enqueueEmbedding).toHaveBeenCalledTimes(1);
});

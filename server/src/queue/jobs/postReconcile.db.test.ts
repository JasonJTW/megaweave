import dbPool from "../../utils/db";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import { createOrg, createPost, createUnit, createUser } from "../../testUtils/db/fixtures";
import { processPostReconciliation } from "./postReconcile";

jest.mock("../queues", () => ({ enqueuePostEmbedding: jest.fn() }));

const enqueueEmbedding = jest.fn().mockResolvedValue(undefined);
const redis = {
  exists: jest.fn().mockResolvedValue(1),
  hSet: jest.fn().mockResolvedValue(1),
};

beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  redis.exists.mockResolvedValue(1);
});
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

  const counts = await processPostReconciliation({ enqueueEmbedding, redis });

  expect(enqueueEmbedding).toHaveBeenCalledTimes(1);
  expect(enqueueEmbedding).toHaveBeenCalledWith({
    postId: eligible.id,
    post: {
      title: "share post", content: "", type: "share", categoryId: 1,
      conditionLevel: 3, tags: null, items: [{ title: "Desk", quantity: 2 }],
      city: null, province: null,
    },
  }, { jobId: `reconcile-embedding-${eligible.id}` });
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

  const counts = await processPostReconciliation({ enqueueEmbedding, redis });

  expect(enqueueEmbedding.mock.calls.map(([data]) => data.postId)).toEqual(ids.slice(50).reverse());
  expect(enqueueEmbedding).toHaveBeenCalledTimes(100);
  expect(enqueueEmbedding).toHaveBeenNthCalledWith(1, expect.objectContaining({ postId: ids[149] }), {
    jobId: `reconcile-embedding-${ids[149]}`,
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

  const counts = await processPostReconciliation({ enqueueEmbedding, redis });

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

  const counts = await processPostReconciliation({ enqueueEmbedding, redis });

  expect(redis.exists).toHaveBeenCalledTimes(501);
  expect(redis.hSet).toHaveBeenCalledTimes(1);
  expect(redis.hSet).toHaveBeenCalledWith(`post:${ids[500]}`, {
    v: expect.any(Buffer), post_id: ids[500], status: "share", scope: "public",
  });
  expect(counts).toEqual({ embeddingsRequeued: 0, vectorsRestored: 1 });
});

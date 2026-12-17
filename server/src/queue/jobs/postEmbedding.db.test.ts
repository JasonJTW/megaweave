import type { Job } from "bullmq";
import type { RowDataPacket } from "mysql2";
import OpenAI from "openai";
import dbPool from "../../utils/db";
import { getVectorRedisClient } from "../../utils/redis";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import {
  createOrg,
  createPost,
  createUnit,
  createUser,
} from "../../testUtils/db/fixtures";
import {
  processPostEmbedding,
  type PostEmbeddingJobData,
} from "./postEmbedding";

jest.mock("openai");
jest.mock("../../utils/redis");

const createEmbedding = jest.fn();
const redis = { hSet: jest.fn().mockResolvedValue(1) };

function jobFor(postId: number): Job<PostEmbeddingJobData> {
  return {
    data: { postId },
    log: jest.fn().mockResolvedValue(undefined),
  } as unknown as Job<PostEmbeddingJobData>;
}

async function storedVector(postId: number): Promise<number[] | null> {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT embedding FROM posts WHERE id = ?",
    [postId],
  );
  return typeof rows[0].embedding === "string"
    ? JSON.parse(rows[0].embedding)
    : rows[0].embedding;
}

beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  createEmbedding.mockReset();
  process.env.OPENAI_API_KEY = "test-openai-key";
  OpenAI.prototype.embeddings = {
    create: createEmbedding,
  } as unknown as OpenAI.Embeddings;
  jest
    .mocked(getVectorRedisClient)
    .mockReturnValue(
      redis as unknown as ReturnType<typeof getVectorRedisClient>,
    );
});
afterAll(closeDatabase);

it("embeds the current Post text when a queued job contains an older edit", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  // A snapshot left by an older producer must also be ignored during rollout.
  const job = jobFor(post.id);
  const legacyPayload = {
    postId: post.id,
    post: {
      title: "Original chair",
      content: "Old description",
      type: "share",
      categoryId: 1,
      conditionLevel: 3,
    },
  };
  job.data = legacyPayload;
  await dbPool.execute(
    "UPDATE posts SET title = 'Current desk', content = 'New description', tags = 'office' WHERE id = ?",
    [post.id],
  );
  await dbPool.execute(
    "UPDATE items SET title = 'Desk', quantity = 2 WHERE post_id = ?",
    [post.id],
  );
  createEmbedding.mockImplementation(async ({ input }: { input: string }) => ({
    data: [
      { embedding: input.includes("Current desk") ? [0.25, -0.5] : [1, 0] },
    ],
  }));

  await processPostEmbedding(job);

  expect(createEmbedding).toHaveBeenCalledWith({
    model: "text-embedding-3-small",
    input: expect.stringContaining("Current desk"),
  });
  expect(createEmbedding.mock.calls[0][0].input).toContain(
    "Description: New description",
  );
  expect(createEmbedding.mock.calls[0][0].input).toContain("Tags: office");
  expect(createEmbedding.mock.calls[0][0].input).toContain("Items: Desk x2");
  expect(await storedVector(post.id)).toEqual([0.25, -0.5]);
  expect(redis.hSet).toHaveBeenCalledWith(`post:${post.id}`, {
    v: Buffer.from(new Float32Array([0.25, -0.5]).buffer),
    post_id: post.id,
    status: "share",
    scope: "public",
  });
});

it("keeps the newer edit's vector when two jobs complete in reverse order", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  let started!: () => void;
  const embeddingStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let finishOld!: (value: { data: { embedding: number[] }[] }) => void;
  const oldEmbedding = new Promise<{ data: { embedding: number[] }[] }>(
    (resolve) => {
      finishOld = resolve;
    },
  );
  createEmbedding.mockImplementationOnce(() => {
    started();
    return oldEmbedding;
  });
  createEmbedding.mockResolvedValueOnce({
    data: [{ embedding: [0.25, -0.5] }],
  });

  const olderJob = processPostEmbedding(jobFor(post.id));
  await embeddingStarted;
  await dbPool.execute("UPDATE posts SET title = 'Newer desk' WHERE id = ?", [
    post.id,
  ]);
  await processPostEmbedding(jobFor(post.id));
  finishOld({ data: [{ embedding: [1, 0] }] });
  await olderJob;

  expect(await storedVector(post.id)).toEqual([0.25, -0.5]);
  expect(redis.hSet).toHaveBeenCalledTimes(1);
  expect(redis.hSet.mock.calls[0][1].v).toEqual(
    Buffer.from(new Float32Array([0.25, -0.5]).buffer),
  );
});

it("skips an in-flight vector after an item-only edit", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  createEmbedding.mockImplementation(async () => {
    await dbPool.execute(
      "UPDATE items SET title = 'Desk', quantity = 2 WHERE post_id = ?",
      [post.id],
    );
    return { data: [{ embedding: [1, 0] }] };
  });

  await processPostEmbedding(jobFor(post.id));

  expect(await storedVector(post.id)).toBeNull();
  expect(redis.hSet).not.toHaveBeenCalled();
});

it("uses the current audience scope and ignores non-text updated_at changes", async () => {
  const author = await createUser("author");
  const org = await createOrg("org");
  const unitId = await createUnit(org, "unit");
  const post = await createPost(author, {
    org: { orgId: org.id, unitId },
    audienceTier: "internal",
  });
  const vector = Array(1536).fill(0.25);
  createEmbedding.mockImplementation(async () => {
    await dbPool.execute(
      "UPDATE posts SET audience_tier = 'members', hot_score = 42, view_count = 1, updated_at = NOW() + INTERVAL 1 MINUTE WHERE id = ?",
      [post.id],
    );
    return { data: [{ embedding: vector }] };
  });

  await processPostEmbedding(jobFor(post.id));

  expect(await storedVector(post.id)).toEqual(vector);
  expect(redis.hSet).toHaveBeenCalledWith(`post:${post.id}`, {
    v: Buffer.from(new Float32Array(vector).buffer),
    post_id: post.id,
    status: "share",
    scope: `org:${org.id}:members`,
  });
});

it("does not recreate a vector after the Post is deleted during OpenAI generation", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  createEmbedding.mockImplementation(async () => {
    await dbPool.execute("UPDATE posts SET deleted_at = NOW() WHERE id = ?", [
      post.id,
    ]);
    return { data: [{ embedding: [1, 0] }] };
  });

  await processPostEmbedding(jobFor(post.id));

  expect(await storedVector(post.id)).toBeNull();
  expect(redis.hSet).not.toHaveBeenCalled();
});

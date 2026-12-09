import { initPostReconcileCron, postReconcileQueue, embeddingQueue, enqueuePostEmbedding, closeQueues } from "./queues";

jest.mock("bullmq", () => ({
  Queue: jest.fn().mockImplementation((_name, opts) => ({
    opts,
    add: jest.fn().mockResolvedValue({}),
    upsertJobScheduler: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
  })),
}));

beforeEach(() => jest.clearAllMocks());

it("schedules post repair every 15 minutes", async () => {
  expect(postReconcileQueue.opts.defaultJobOptions).toEqual(expect.objectContaining({
    attempts: 2, removeOnComplete: { count: 50 }, removeOnFail: { count: 50 },
  }));
  await initPostReconcileCron();
  expect(postReconcileQueue.upsertJobScheduler).toHaveBeenCalledWith(
    "cron-post-reconcile", { pattern: "*/15 * * * *" }, { name: "reconcile-posts" },
  );
});

it("preserves the reconciliation job id and backoff when enqueueing an embedding", async () => {
  const data = { postId: 7, post: { title: "Desk", content: "", type: "share" as const, categoryId: 1, conditionLevel: 3 } };
  await enqueuePostEmbedding(data, {
    jobId: "reconcile-embedding-7", backoff: { type: "exponential", delay: 60_000 },
  });
  expect(embeddingQueue.add).toHaveBeenCalledWith("generate-embedding", data, {
    delay: 500, jobId: "reconcile-embedding-7", backoff: { type: "exponential", delay: 60_000 },
  });
});

it("closes the post repair queue with the other producers", async () => {
  await closeQueues();
  expect(postReconcileQueue.close).toHaveBeenCalledTimes(1);
});

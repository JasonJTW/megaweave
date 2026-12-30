import { Queue } from "bullmq";
import {
  initPostReconcileCron,
  postReconcileQueue,
  embeddingQueue,
  deliveryRefundQueue,
  enqueueDeliveryRefund,
  enqueuePostEmbedding,
  resumeDeliveryRefund,
  enqueueMessageUploadImages,
  closeQueues,
  enqueuePostDeleteImages,
  enqueuePostUploadImages,
  postImageQueue,
} from "./queues";

jest.mock("bullmq", () => ({
  Queue: jest.fn().mockImplementation((_name, opts) => ({
    opts,
    add: jest.fn().mockResolvedValue({}),
    getJob: jest.fn().mockResolvedValue(undefined),
    upsertJobScheduler: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
  })),
}));
jest.mock("../utils/redis");

describe("queue retention policies", () => {
  it.each(jest.mocked(Queue).mock.calls)(
    "%s removes completed and failed jobs",
    (_name, options) => {
      expect(options?.defaultJobOptions?.removeOnComplete).toBeDefined();
      expect(options?.defaultJobOptions?.removeOnComplete).not.toBe(false);
      expect(options?.defaultJobOptions?.removeOnFail).toBeDefined();
      expect(options?.defaultJobOptions?.removeOnFail).not.toBe(false);
    },
  );
});

describe("post-image jobs", () => {
  beforeEach(() => {
    jest.mocked(postImageQueue.add).mockClear();
    jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keeps 500 completed jobs and seven days of failures without changing retries", () => {
    const postImageCall = jest
      .mocked(Queue)
      .mock.calls.find(([name]) => name === "post-image");

    expect(postImageCall?.[1]?.defaultJobOptions).toEqual({
      attempts: 5,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: { count: 500 },
      removeOnFail: { age: 604800 },
    });
  });

  it.each([
    ["upload-images", () => enqueuePostUploadImages({ postId: 42, files: [] })],
    [
      "delete-images",
      () => enqueuePostDeleteImages({ s3Keys: ["posts/image.webp"] }),
    ],
  ] as const)(
    "%s does not disable the queue retention policies",
    async (name, enqueue) => {
      await enqueue();

      const add = jest.mocked(postImageQueue.add);
      expect(add).toHaveBeenCalledTimes(1);
      expect(add.mock.calls[0]?.[0]).toBe(name);
      const options = add.mock.calls[0]?.[2];
      expect(options?.removeOnComplete).not.toBe(false);
      expect(options?.removeOnFail).not.toBe(false);
    },
  );
});

describe("post-reconcile jobs", () => {
  beforeEach(() => jest.clearAllMocks());
  it("schedules post repair every 15 minutes", async () => {
    expect(postReconcileQueue.opts.defaultJobOptions).toEqual(
      expect.objectContaining({
        attempts: 2,
        removeOnComplete: { count: 50 },
        removeOnFail: { count: 50 },
      }),
    );
    await initPostReconcileCron();
    expect(postReconcileQueue.upsertJobScheduler).toHaveBeenCalledWith(
      "cron-post-reconcile",
      { pattern: "*/15 * * * *" },
      { name: "reconcile-posts" },
    );
  });

  it("preserves the reconciliation job id and backoff when enqueueing an embedding", async () => {
    const data = {
      postId: 7,
    };
    await enqueuePostEmbedding(data, {
      jobId: "reconcile-embedding-7",
      backoff: { type: "exponential", delay: 60_000 },
    });
    expect(embeddingQueue.add).toHaveBeenCalledWith(
      "generate-embedding",
      data,
      {
        delay: 500,
        jobId: "reconcile-embedding-7",
        backoff: { type: "exponential", delay: 60_000 },
      },
    );
  });

  it("closes the post repair queue with the other producers", async () => {
    await closeQueues();
    expect(postReconcileQueue.close).toHaveBeenCalledTimes(1);
  });
});

it("deduplicates direct and recovery enqueues for the same message", async () => {
  const data = { messageId: 42, files: [] };
  await enqueueMessageUploadImages(data);
  expect(postImageQueue.add).toHaveBeenCalledWith(
    "upload-message-images",
    data,
    { jobId: "message-images-42" },
  );
});

it("retries an exhausted message image job instead of deduplicating it", async () => {
  const job = {
    getState: jest.fn().mockResolvedValue("failed"),
    retry: jest.fn().mockResolvedValue(undefined),
  };
  jest.mocked(postImageQueue.getJob).mockResolvedValueOnce(job as never);
  jest.mocked(postImageQueue.add).mockClear();
  await enqueueMessageUploadImages({ messageId: 42, files: [] });
  expect(job.retry).toHaveBeenCalledWith("failed", {
    resetAttemptsMade: true,
    resetAttemptsStarted: true,
  });
  expect(postImageQueue.add).not.toHaveBeenCalled();
});

it.each(["waiting", "active", "delayed", "completed"])(
  "does not retry an existing %s image job",
  async (state) => {
    const job = {
      getState: jest.fn().mockResolvedValue(state),
      retry: jest.fn(),
    };
    jest.mocked(postImageQueue.getJob).mockResolvedValueOnce(job as never);
    jest.mocked(postImageQueue.add).mockClear();
    await enqueueMessageUploadImages({ messageId: 42, files: [] });
    expect(job.retry).not.toHaveBeenCalled();
    expect(postImageQueue.add).not.toHaveBeenCalled();
  },
);

describe("delivery refund jobs", () => {
  const existing = (state: string) => {
    const job = {
      getState: jest.fn().mockResolvedValue(state),
      retry: jest.fn().mockResolvedValue(undefined),
    };
    jest.mocked(deliveryRefundQueue.getJob).mockResolvedValueOnce(job as never);
    return job;
  };
  beforeEach(() => {
    jest.mocked(deliveryRefundQueue.add).mockClear();
    jest.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => jest.mocked(console.log).mockRestore());

  it("restarts a failed refund job with a fresh set of attempts", async () => {
    const job = existing("failed");
    await resumeDeliveryRefund(7);
    expect(deliveryRefundQueue.getJob).toHaveBeenCalledWith(
      "delivery-refund-7",
    );
    expect(job.retry).toHaveBeenCalledWith("failed", {
      resetAttemptsMade: true,
      resetAttemptsStarted: true,
    });
    expect(deliveryRefundQueue.add).not.toHaveBeenCalled();
  });

  it.each(["waiting", "active", "delayed", "completed"])(
    "leaves a %s refund job alone",
    async (state) => {
      const job = existing(state);
      await resumeDeliveryRefund(7);
      expect(job.retry).not.toHaveBeenCalled();
      expect(deliveryRefundQueue.add).not.toHaveBeenCalled();
    },
  );

  it("adds the job when it was never enqueued", async () => {
    await resumeDeliveryRefund(7);
    expect(deliveryRefundQueue.add).toHaveBeenCalledWith(
      "refund-delivery",
      { deliveryOrderId: 7, reason: "REFUND_SWEEP" },
      { jobId: "delivery-refund-7" },
    );
  });

  it("does not restart a failed job from a direct enqueue", async () => {
    jest.mocked(deliveryRefundQueue.getJob).mockClear();
    await enqueueDeliveryRefund({ deliveryOrderId: 7, reason: "CANCELLED" });
    expect(deliveryRefundQueue.getJob).not.toHaveBeenCalled();
    expect(deliveryRefundQueue.add).toHaveBeenCalledTimes(1);
  });
});

import { startWorkers, stopWorkers, getActiveWorkers } from "./workers";
import { UnrecoverableError, Worker } from "bullmq";
import { RefundRunEndedError } from "./jobs/deliveryRefund";
import { initPostReconcileCron } from "./queues";
import { processPostReconciliation } from "./jobs/postReconcile";
import { reportFailure } from "../utils/failureReporter";
import { deliverPush } from "../services/push";

jest.mock("../utils/failureReporter");
jest.mock("./jobs/postReconcile");
jest.mock("../services/push", () => ({ deliverPush: jest.fn() }));

jest.mock("bullmq", () => {
  const original = jest.requireActual("bullmq");
  return {
    ...original,
    Worker: jest.fn().mockImplementation((queueName: string) => {
      return {
        name: queueName,
        on: jest.fn(),
        close: jest.fn().mockResolvedValue(undefined),
      };
    }),
  };
});

jest.mock("./queues", () => ({
  initUserVectorFlushCron: jest.fn().mockResolvedValue(undefined),
  initPostReconcileCron: jest.fn().mockResolvedValue(undefined),
  initDeliveryReconcileCron: jest.fn().mockResolvedValue(undefined),
  initOrgAutoReleaseCron: jest.fn().mockResolvedValue(undefined),
  initOrgPendingPublicCron: jest.fn().mockResolvedValue(undefined),
}));

interface MockBullMQWorker {
  name: string;
  close: jest.Mock;
  on: jest.Mock;
}

describe("Worker Lifecycle & Graceful Shutdown (Slice 2)", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
  });

  afterEach(async () => {
    await stopWorkers();
    jest.restoreAllMocks();
  });

  it("should start all 13 workers and track them in getActiveWorkers", async () => {
    await startWorkers();
    const workers = getActiveWorkers() as unknown as MockBullMQWorker[];

    expect(workers.length).toBe(13);
    const workerNames = workers.map((w) => w.name);
    expect(workerNames).toContain("post-image");
    expect(workerNames).toContain("post-reconcile");
    expect(initPostReconcileCron).toHaveBeenCalledTimes(1);
    expect(workerNames).toContain("email");
    expect(workerNames).toContain("post-embedding");
    expect(workerNames).toContain("user-vector");
    expect(workerNames).toContain("hot-score");
    expect(workerNames).toContain("user-vector-flush");
    expect(workerNames).toContain("delivery-reconcile");
    expect(workerNames).toContain("delivery-refund");
    expect(workerNames).toContain("delivery-dispatch-check");
    expect(workerNames).toContain("org-auto-release");
    expect(workerNames).toContain("org-pending-public");
    expect(workerNames).toContain("push-delivery");
  });

  it("delivers a Push for each push-delivery job", async () => {
    await startWorkers();
    const [, processor] = jest
      .mocked(Worker)
      .mock.calls.find(([queue]) => queue === "push-delivery")!;
    const process = processor as (job: {
      name: string;
      data: unknown;
    }) => Promise<unknown>;
    const data = { kind: "notification", notificationId: 7 };

    await process({ name: "deliver-push", data });

    expect(deliverPush).toHaveBeenCalledWith(data);
  });

  it("runs post reconciliation through a worker with concurrency one", async () => {
    await startWorkers();
    const calls = jest.mocked(Worker).mock.calls;
    const [, processor, options] = calls.find(
      ([queue]) => queue === "post-reconcile",
    )!;
    expect(options).toEqual(expect.objectContaining({ concurrency: 1 }));
    const process = processor as (job: { name: string }) => Promise<unknown>;
    jest.mocked(processPostReconciliation).mockResolvedValue({
      embeddingsRequeued: 2,
      vectorsRestored: 3,
      imageJobsRetried: 4,
    });
    await expect(process({ name: "reconcile-posts" })).resolves.toEqual({
      embeddingsRequeued: 2,
      vectorsRestored: 3,
      imageJobsRetried: 4,
    });
    expect(processPostReconciliation).toHaveBeenCalledWith();
  });

  it("should gracefully close all workers on stopWorkers() and empty active workers", async () => {
    await startWorkers();
    const workers = getActiveWorkers() as unknown as MockBullMQWorker[];
    expect(workers.length).toBe(13);

    const closeMocks = workers.map((w) => w.close);

    await stopWorkers();

    closeMocks.forEach((closeFn: jest.Mock) => {
      expect(closeFn).toHaveBeenCalledTimes(1);
    });

    expect(getActiveWorkers().length).toBe(0);
  });

  it("should be idempotent and safe when stopWorkers() is called multiple times or when no workers are active", async () => {
    await expect(stopWorkers()).resolves.toBeUndefined();
    await expect(stopWorkers()).resolves.toBeUndefined();
  });

  it("reports a refund job that BullMQ gave up on, but not one that ended its own run", async () => {
    await startWorkers();
    const worker = (getActiveWorkers() as unknown as MockBullMQWorker[]).find(
      (w) => w.name === "delivery-refund",
    )!;
    const [, failed] = worker.on.mock.calls.find(([e]) => e === "failed")!;
    const job = {
      id: "delivery-refund-7",
      name: "refund-delivery",
      attemptsMade: 1,
      finishedOn: Date.now(),
      opts: { attempts: 3 },
    };

    failed(job, new RefundRunEndedError("rejected, retrying automatically"));
    expect(reportFailure).not.toHaveBeenCalled();

    const stalled = new UnrecoverableError("job stalled");
    failed(job, stalled);
    expect(reportFailure).toHaveBeenCalledWith(
      "QUEUE_JOB_FAILED",
      stalled,
      expect.objectContaining({ queue: "delivery-refund" }),
    );
  });

  it.each([
    "post-image",
    "email",
    "post-embedding",
    "user-vector",
    "hot-score",
    "user-vector-flush",
    "delivery-reconcile",
    "delivery-refund",
    "post-reconcile",
    "delivery-dispatch-check",
    "org-auto-release",
    "org-pending-public",
    "push-delivery",
  ])(
    "reports exhausted jobs from %s, but keeps intermediate failures local",
    async (queue) => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      await startWorkers();
      const worker = (getActiveWorkers() as unknown as MockBullMQWorker[]).find(
        (w) => w.name === queue,
      )!;
      const failed = worker.on.mock.calls.find(
        ([event]) => event === "failed",
      )![1];
      const error = new Error("job failed");
      const job = {
        id: "job-7",
        name: "work",
        attemptsMade: 2,
        opts: { attempts: 3 },
      };

      failed(job, error);
      expect(reportFailure).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(queue), error);

      failed({ ...job, attemptsMade: 3 }, error);
      expect(reportFailure).toHaveBeenCalledTimes(1);
      expect(reportFailure).toHaveBeenLastCalledWith(
        "QUEUE_JOB_FAILED",
        error,
        {
          queue,
          jobId: "job-7",
          jobName: "work",
        },
      );

      jest.mocked(reportFailure).mockClear();
      failed({ ...job, attemptsMade: 1, opts: {} }, error);
      expect(reportFailure).toHaveBeenCalledTimes(1);

      //* BullMQ gave up early: a job that stalled too often is not tried again
      jest.mocked(reportFailure).mockClear();
      failed({ ...job, attemptsMade: 1, finishedOn: 1_767_000_000_000 }, error);
      expect(reportFailure).toHaveBeenCalledTimes(1);

      jest.mocked(reportFailure).mockClear();
      failed(undefined, error);
      expect(reportFailure).toHaveBeenCalledTimes(1);
      expect(reportFailure).toHaveBeenLastCalledWith(
        "QUEUE_JOB_FAILED",
        error,
        {
          queue,
          jobId: undefined,
          jobName: undefined,
        },
      );
    },
  );
});

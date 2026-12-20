import dbPool from "./db";
import { enqueuePushDelivery } from "../queue/queues";
import { reportFailure } from "./failureReporter";
import { createNotification } from "./notificationService";

jest.mock("./db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));
jest.mock("../queue/queues", () => ({
  enqueuePushDelivery: jest.fn(),
}));
jest.mock("./failureReporter", () => ({ reportFailure: jest.fn() }));

const query = dbPool.query as jest.Mock;
const enqueue = enqueuePushDelivery as jest.Mock;

const notification = {
  recipient_id: 42,
  sender_id: 7,
  type: "LIKE" as const,
  title: "New Like",
  content: "Alice liked your post",
  params: { actorName: "Alice", postTitle: "Chair" },
  link: "/item/abc",
};

beforeEach(() => {
  jest.clearAllMocks();
  query.mockResolvedValue([{ insertId: 99 }]);
  enqueue.mockResolvedValue(undefined);
});

describe("createNotification", () => {
  it("enqueues a Push delivery for the stored Notification", async () => {
    const io = { to: jest.fn().mockReturnValue({ emit: jest.fn() }) };

    const created = await createNotification(io, notification);

    expect(created.id).toBe(99);
    expect(enqueue).toHaveBeenCalledWith({
      kind: "notification",
      notificationId: 99,
    });
    expect(io.to).toHaveBeenCalledWith("user_42");
  });

  it("still succeeds and reports the failure when the enqueue rejects", async () => {
    enqueue.mockRejectedValue(new Error("redis down"));

    await expect(createNotification(null, notification)).resolves.toMatchObject(
      { id: 99 },
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(reportFailure).toHaveBeenCalledWith(
      "PUSH_ENQUEUE_FAILED",
      expect.any(Error),
      { notificationId: 99 },
    );
  });

  it("does not wait for the queue before returning", async () => {
    enqueue.mockReturnValue(new Promise(() => {}));

    await expect(createNotification(null, notification)).resolves.toMatchObject(
      { id: 99 },
    );
  });

  it("still succeeds when the enqueue throws synchronously", async () => {
    enqueue.mockImplementation(() => {
      throw new Error("queue unavailable");
    });

    await expect(createNotification(null, notification)).resolves.toMatchObject(
      { id: 99 },
    );
    expect(reportFailure).toHaveBeenCalledWith(
      "PUSH_ENQUEUE_FAILED",
      expect.any(Error),
      { notificationId: 99 },
    );
  });
});

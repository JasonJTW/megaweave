import type { Job } from "bullmq";
import sharp from "sharp";
import dbPool from "../../utils/db";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import { createUser } from "../../testUtils/db/fixtures";
import { messageService } from "../../utils/messageService";
import { defaultImageStorage } from "../../storage/ImageStorage";
import { postImageQueue } from "../queues";
import { processMessageImageReconciliation } from "./messageImages";
import {
  processMessageUploadImages,
  type MessageUploadImageJobData,
} from "./postImage";

// Only the outbound queue/storage adapters are mocked; message persistence is real.
jest.mock("bullmq", () => ({
  Queue: jest
    .fn()
    .mockImplementation(() => ({ getJob: jest.fn(), add: jest.fn() })),
}));
jest.mock("../connection", () => ({ bullmqConnection: {} }));
jest.mock("../../storage/ImageStorage", () => ({
  defaultImageStorage: {
    getObjectSize: jest.fn(),
    getObjectBuffer: jest.fn(),
    upload: jest.fn(),
    delete: jest.fn(),
    exists: jest.fn(),
  },
}));
beforeEach(resetDb);
afterAll(closeDatabase);

it("recovers an exhausted message job through the real enqueue helper and completes its durable handoff", async () => {
  const sender = await createUser("sender");
  const recipient = await createUser("recipient");
  const conversationId = await messageService.getConversationId(
    sender.id,
    recipient.id,
  );
  const files = [
    { stagingKey: "staging/messages/recover", s3Key: "messages/recover.webp" },
  ];
  const message = await messageService.createMessage(
    conversationId,
    sender.id,
    "",
    [{ url: files[0].s3Key, type: "image" }],
    "text",
    { pendingImageUploads: files },
  );
  const exhausted = {
    data: { messageId: message.id, files },
    attemptsMade: 5,
    getState: jest.fn().mockResolvedValue("failed"),
    retry: jest.fn().mockResolvedValue(undefined),
    log: jest.fn().mockResolvedValue(0),
  };
  jest.mocked(postImageQueue.getJob).mockResolvedValue(exhausted as never);
  await expect(processMessageImageReconciliation()).resolves.toBe(1);
  expect(exhausted.retry).toHaveBeenCalledWith("failed", {
    resetAttemptsMade: true,
    resetAttemptsStarted: true,
  });
  expect(postImageQueue.add).not.toHaveBeenCalled();
  jest.mocked(defaultImageStorage.delete).mockResolvedValue(undefined);
  jest.mocked(defaultImageStorage.upload).mockResolvedValue({
    key: files[0].s3Key,
    url: "https://cdn.test/" + files[0].s3Key,
  });
  jest.mocked(defaultImageStorage.getObjectBuffer).mockResolvedValue(
    await sharp({
      create: { width: 2, height: 2, channels: 3, background: "blue" },
    })
      .jpeg()
      .toBuffer(),
  );
  await processMessageUploadImages(
    exhausted as unknown as Job<MessageUploadImageJobData>,
  );
  const [rows] = await dbPool.query<import("mysql2").RowDataPacket[]>(
    "SELECT metadata FROM messages WHERE id = ?",
    [message.id],
  );
  expect(rows[0].metadata.pendingImageUploads).toBeUndefined();
  exhausted.retry.mockClear();
  await expect(processMessageImageReconciliation()).resolves.toBe(0);
  expect(exhausted.retry).not.toHaveBeenCalled();
});

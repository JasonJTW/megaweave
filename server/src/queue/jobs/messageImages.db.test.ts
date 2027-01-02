import type { Job } from "bullmq";
import sharp from "sharp";
import dbPool from "../../utils/db";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import { createUser } from "../../testUtils/db/fixtures";
import { messageService } from "../../utils/messageService";
import { defaultImageStorage } from "../../storage/ImageStorage";
import { processMessageImageReconciliation } from "./messageImages";
import { processPostReconciliation } from "./postReconcile";
import { enqueueMessageUploadImages } from "../queues";
import {
  processMessageUploadImages,
  type MessageUploadImageJobData,
} from "./postImage";

jest.mock("../../storage/ImageStorage", () => ({
  defaultImageStorage: {
    getObjectSize: jest.fn(),
    getObjectBuffer: jest.fn(),
    upload: jest.fn(),
    delete: jest.fn(),
    exists: jest.fn(),
    getUrl: jest.fn((key: string) => `https://cdn.test/${key}`),
  },
}));
jest.mock("../queues", () => ({ enqueueMessageUploadImages: jest.fn() }));

const files = [
  { stagingKey: "staging/messages/photo.jpg", s3Key: "messages/photo.webp" },
];
const enqueue = jest.fn<Promise<void>, [MessageUploadImageJobData]>();
const storage = jest.mocked(defaultImageStorage);
beforeEach(async () => {
  await resetDb();
  jest.resetAllMocks();
  enqueue.mockResolvedValue(undefined);
  storage.upload.mockResolvedValue(undefined as never);
  storage.delete.mockResolvedValue(undefined as never);
  storage.exists.mockResolvedValue(false);
});
afterAll(closeDatabase);

async function saveImageMessage() {
  const sender = await createUser("image-sender");
  const recipient = await createUser("image-recipient");
  const conversationId = await messageService.getConversationId(
    sender.id,
    recipient.id,
  );
  return messageService.createMessage(
    conversationId,
    sender.id,
    "photo",
    [{ url: files[0].s3Key, type: "image" }],
    "text",
    { pendingImageUploads: files },
  );
}

it("retains a durable image handoff across enqueue failure and clears it only after upload", async () => {
  const message = await saveImageMessage();
  enqueue.mockRejectedValueOnce(new Error("queue offline"));
  await expect(processMessageImageReconciliation(enqueue)).rejects.toThrow();
  expect(enqueue).toHaveBeenCalledWith({ messageId: message.id, files });
  enqueue.mockClear();
  await expect(processMessageImageReconciliation(enqueue)).resolves.toBe(1);
  expect(enqueue).toHaveBeenCalledWith({ messageId: message.id, files });
  const jpeg = await sharp({
    create: { width: 2, height: 2, channels: 3, background: "red" },
  })
    .jpeg()
    .toBuffer();
  storage.getObjectBuffer.mockResolvedValue(jpeg);
  const job = {
    data: { messageId: message.id, files },
    log: jest.fn().mockResolvedValue(0),
  } as unknown as Job<MessageUploadImageJobData>;
  await processMessageUploadImages(job);
  const [rows] = await dbPool.query<import("mysql2").RowDataPacket[]>(
    "SELECT metadata FROM messages WHERE id = ?",
    [message.id],
  );
  expect(rows[0].metadata.pendingImageUploads).toBeUndefined();
  enqueue.mockClear();
  await expect(processMessageImageReconciliation(enqueue)).resolves.toBe(0);
  expect(enqueue).not.toHaveBeenCalled();
});

it("keeps the handoff if image processing fails", async () => {
  const message = await saveImageMessage();
  storage.getObjectBuffer.mockResolvedValue(Buffer.from("invalid"));
  const job = {
    data: { messageId: message.id, files },
    log: jest.fn().mockResolvedValue(0),
  } as unknown as Job<MessageUploadImageJobData>;
  await expect(processMessageUploadImages(job)).rejects.toThrow();
  await expect(processMessageImageReconciliation(enqueue)).resolves.toBe(1);
  expect(enqueue).toHaveBeenCalledWith({ messageId: message.id, files });
});

it("rolls back the handoff with a failed message attachment write", async () => {
  const sender = await createUser("sender");
  const recipient = await createUser("recipient");
  const conversationId = await messageService.getConversationId(
    sender.id,
    recipient.id,
  );
  await expect(
    messageService.createMessage(
      conversationId,
      sender.id,
      "photo",
      [{ url: "x".repeat(501), type: "image" }],
      "text",
      { pendingImageUploads: files },
    ),
  ).rejects.toThrow();
  await expect(processMessageImageReconciliation(enqueue)).resolves.toBe(0);
  expect(enqueue).not.toHaveBeenCalled();
});

it("runs message handoff repair from the existing reconciliation entry point", async () => {
  const message = await saveImageMessage();
  jest.mocked(enqueueMessageUploadImages).mockResolvedValue(undefined);
  await processPostReconciliation({
    enqueueEmbedding: jest.fn().mockResolvedValue(undefined),
    getEmbeddingJob: jest.fn().mockResolvedValue(undefined),
    redis: {
      exists: jest.fn(),
      hSet: jest.fn(),
      del: jest.fn(),
      sendCommand: jest.fn(),
    },
    postImageQueue: { getFailed: jest.fn().mockResolvedValue([]) },
  });
  expect(enqueueMessageUploadImages).toHaveBeenCalledWith({
    messageId: message.id,
    files,
  });
});

it("scans beyond a full page and continues after an older handoff fails", async () => {
  const message = await saveImageMessage();
  for (let i = 0; i < 100; i++) {
    await messageService.createMessage(
      message.conversation_id,
      message.sender_id,
      "photo",
      [{ url: files[0].s3Key, type: "image" }],
      "text",
      { pendingImageUploads: files },
    );
  }
  enqueue.mockRejectedValueOnce(new Error("first failed"));
  await expect(processMessageImageReconciliation(enqueue)).rejects.toThrow(
    "1 message",
  );
  expect(enqueue).toHaveBeenCalledTimes(101);
  expect(new Set(enqueue.mock.calls.map(([data]) => data.messageId)).size).toBe(
    101,
  );
});

it("does not retry image handoffs after the staging repair window", async () => {
  const message = await saveImageMessage();
  await dbPool.execute(
    "UPDATE messages SET created_at = NOW() - INTERVAL 21 HOUR WHERE id = ?",
    [message.id],
  );
  await expect(processMessageImageReconciliation(enqueue)).resolves.toBe(0);
  expect(enqueue).not.toHaveBeenCalled();
});

import { messageService, Message } from "./messageService";
import { defaultImageStorage } from "../storage/ImageStorage";

jest.mock("./db", () => ({ __esModule: true, default: {} }));
jest.mock("../storage/ImageStorage", () => ({
  defaultImageStorage: {
    getUrl: jest.fn((key: string) => `https://cdn.test/${key}`),
  },
}));

it("presents stored message image keys as URLs while preserving existing attachment URLs", () => {
  const message: Message = {
    id: 1,
    conversation_id: 2,
    sender_id: 3,
    content: "",
    is_read: false,
    created_at: new Date("2026-12-01T00:00:00Z"),
    attachments: ["messages/photo.webp", "https://legacy.test/photo.jpg"].map(
      (file_url, i) => ({
        id: i + 1,
        message_id: 1,
        file_url,
        file_type: "image",
        created_at: new Date(),
      }),
    ),
  };
  const dto = messageService.toMessageDTO(message, "sender");
  expect(dto.attachments?.map((attachment) => attachment.file_url)).toEqual([
    "https://cdn.test/messages/photo.webp",
    "https://legacy.test/photo.jpg",
  ]);
  expect(defaultImageStorage.getUrl).toHaveBeenCalledWith(
    "messages/photo.webp",
  );
  expect(message.attachments?.[0].file_url).toBe("messages/photo.webp");
});

it("hides pending image handoffs from message DTOs without losing public metadata", () => {
  const metadata = {
    pendingImageUploads: [{ stagingKey: "staging/messages/private" }],
    title: "public",
  };
  const dto = messageService.toMessageDTO({
    id: 1,
    conversation_id: 2,
    sender_id: 3,
    content: "",
    is_read: false,
    created_at: new Date(),
    metadata,
  });
  expect(dto.metadata).toEqual({ title: "public" });
  expect(metadata.pendingImageUploads).toBeDefined();
});

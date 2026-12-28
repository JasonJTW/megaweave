/**
 * POST /api/messages 附帶的貼文資訊（ADR 0003）：
 * - post_id 是 client 帶入的 id，格式錯是 client bug → 400 INVALID_REQUEST。
 * - 只要帶了 post_id 就檢查可見性：寄件人與收件人都要看得到，任一方看不到 → 404，
 *   不上傳附件、不建立任何訊息，不論 item_id／item_title 有沒有一起帶（檢查與寫入路徑不能各走各的）。
 *   只檢查寄件人的話，Internal 成員就能把 Internal 物品的資訊私訊給組織外的人。
 */

import express from "express";
import { request } from "./testUtils/testApi";
import messagesRouter from "./messages";
import { messageService } from "./utils/messageService";
import { defaultImageStorage } from "./storage/ImageStorage";
import {
  enqueueMessageUploadImages,
  enqueuePushDelivery,
} from "./queue/queues";
import { errorMiddleware } from "./utils/errorHandler";
import {
  FakeMembership,
  fakeVisibleToViewer,
  MEMBERSHIP_SQL,
} from "./testUtils/fakePostVisibility";

const SENDER = { userId: 20, public_id: "sender-pub", role: "user" };
const RECIPIENT_ID = 30;
const INTERNAL_POST = { id: 5, org_id: 7, audience_tier: "internal" };

const INTERNAL_ACCESS: FakeMembership[] = [
  { org_id: 7, access_level: "internal" },
];

const normalize = (sql: string) => sql.replace(/\s+/g, " ").trim();

//* user id → 組織成員資格；預設兩人都不是組織成員
let mockMemberships: Record<number, FakeMembership[]> = {};

jest.mock("./utils/db", () => ({
  __esModule: true,
  default: {
    execute: jest.fn(async (rawSql: string, params: unknown[]) => {
      const sql = normalize(rawSql);
      if (sql === MEMBERSHIP_SQL)
        return [mockMemberships[params[0] as number] ?? []];
      if (sql.startsWith("SELECT 1 FROM posts p WHERE p.id = ?")) {
        const visible =
          params[0] === INTERNAL_POST.id &&
          fakeVisibleToViewer(sql, INTERNAL_POST, params.slice(1));
        return [visible ? [{ 1: 1 }] : []];
      }
      throw new Error(`unexpected SQL: ${sql}`);
    }),
  },
}));

jest.mock("./middleware/auth", () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = SENDER;
    next();
  },
  requireVerifiedEmail: (_req: unknown, _res: unknown, next: () => void) =>
    next(),
}));

jest.mock("./utils/messageService", () => ({
  messageService: {
    getUserIdByPublicId: jest.fn(async () => RECIPIENT_ID),
    getConversationId: jest.fn().mockResolvedValue(1),
    createMessage: jest.fn().mockResolvedValue({ id: 1 }),
    toMessageDTO: jest.fn().mockReturnValue({}),
  },
}));

jest.mock("./storage/ImageStorage", () => ({
  defaultImageStorage: {
    getPresignedUploadUrl: jest
      .fn()
      .mockResolvedValue("https://staging.test/upload"),
    upload: jest.fn().mockResolvedValue({ url: "https://cdn.test/a.png" }),
  },
}));

jest.mock("./queue/queues", () => ({
  enqueueMessageUploadImages: jest.fn().mockResolvedValue(undefined),
  enqueuePushDelivery: jest.fn().mockResolvedValue(undefined),
}));

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/messages", messagesRouter);
  app.use(errorMiddleware);
  return app;
}

const send = (fields: Record<string, unknown>, withAttachment = false) =>
  request(makeApp())
    .post("/api/messages")
    .send({
      recipient_public_id: "recipient-pub",
      content: "hi",
      ...(withAttachment && { stagingKeys: ["staging/messages/a.png"] }),
      ...fields,
    });

beforeEach(() => {
  jest.clearAllMocks();
  mockMemberships = {};
});

it.each(["/api/messages", "/api/messages/start"])(
  "%s rejects yourself with INVALID_REQUEST before creating anything",
  async (path) => {
    jest
      .mocked(messageService.getUserIdByPublicId)
      .mockResolvedValueOnce(SENDER.userId);

    const res = await request(makeApp())
      .post(path)
      .send({
        recipient_public_id: SENDER.public_id,
        content: "hi",
        stagingKeys: ["staging/messages/a.png"],
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
    expect(messageService.getConversationId).not.toHaveBeenCalled();
    expect(messageService.createMessage).not.toHaveBeenCalled();
    expect(enqueueMessageUploadImages).not.toHaveBeenCalled();
  },
);

describe("POST /api/messages with post info", () => {
  it.each(["abc", "1.5", "-1", "0", "5abc"])(
    "rejects a malformed post_id (%s) with INVALID_REQUEST and sends nothing",
    async (postId) => {
      const res = await send({
        item_id: "9",
        item_title: "Projector",
        post_id: postId,
      });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_REQUEST");
      expect(messageService.createMessage).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["with item info", { item_id: "9", item_title: "Projector" }],
    ["without item info", {}],
  ])(
    "returns 404 for a post the sender cannot see (%s) and sends nothing",
    async (_name, item) => {
      const res = await send({ ...item, post_id: String(INTERNAL_POST.id) });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe("POST_NOT_FOUND");
      expect(messageService.createMessage).not.toHaveBeenCalled();
    },
  );

  it("returns 404 when only the sender can see the post, before uploading or sending", async () => {
    mockMemberships = { [SENDER.userId]: INTERNAL_ACCESS };

    const res = await send(
      {
        item_id: "9",
        item_title: "Projector",
        post_id: String(INTERNAL_POST.id),
      },
      true,
    );

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("POST_NOT_FOUND");
    expect(defaultImageStorage.upload).not.toHaveBeenCalled();
    expect(messageService.createMessage).not.toHaveBeenCalled();
  });

  it("returns 404 when only the recipient can see the post", async () => {
    mockMemberships = { [RECIPIENT_ID]: INTERNAL_ACCESS };

    const res = await send({ post_id: String(INTERNAL_POST.id) }, true);

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("POST_NOT_FOUND");
    expect(defaultImageStorage.upload).not.toHaveBeenCalled();
    expect(messageService.createMessage).not.toHaveBeenCalled();
  });

  it("sends the message when both sides can see the post", async () => {
    mockMemberships = {
      [SENDER.userId]: INTERNAL_ACCESS,
      [RECIPIENT_ID]: INTERNAL_ACCESS,
    };

    const res = await send({ post_id: String(INTERNAL_POST.id) });

    expect(res.status).toBeLessThan(300);
    expect(messageService.createMessage).toHaveBeenCalled();
  });

  it("sends a plain message without post info", async () => {
    const res = await send({});

    expect(res.status).toBeLessThan(300);
    expect(messageService.createMessage).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/messages Push", () => {
  it("enqueues a Push of the message for the recipient only", async () => {
    jest.mocked(messageService.createMessage).mockResolvedValueOnce({
      id: 42,
    } as never);

    const res = await send({});

    expect(res.status).toBe(201);
    expect(enqueuePushDelivery).toHaveBeenCalledTimes(1);
    expect(enqueuePushDelivery).toHaveBeenCalledWith({
      kind: "message",
      messageId: 42,
      recipientId: RECIPIENT_ID,
    });
  });

  it("does not push the system message written before the first message about an item", async () => {
    jest
      .mocked(messageService.createMessage)
      .mockResolvedValueOnce({ id: 7 } as never)
      .mockResolvedValueOnce({ id: 8 } as never);

    const res = await send({ item_id: "9", item_title: "Projector" });

    expect(res.status).toBe(201);
    expect(messageService.createMessage).toHaveBeenNthCalledWith(
      1,
      1,
      SENDER.userId,
      "Start Weaving",
      undefined,
      "system_start_weaving",
      expect.anything(),
    );
    expect(enqueuePushDelivery).toHaveBeenCalledTimes(1);
    expect(enqueuePushDelivery).toHaveBeenCalledWith({
      kind: "message",
      messageId: 8,
      recipientId: RECIPIENT_ID,
    });
  });

  it("keeps the message sent when the Push cannot be enqueued", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest
      .mocked(enqueuePushDelivery)
      .mockRejectedValueOnce(new Error("queue offline"));

    const res = await send({});

    expect(res.status).toBe(201);
  });

  it("enqueues no Push when the message is not sent", async () => {
    const res = await send({ content: "" });

    expect(res.status).toBe(400);
    expect(enqueuePushDelivery).not.toHaveBeenCalled();
  });
});

describe("POST /api/messages with staged images", () => {
  it("saves final image keys and enqueues one job after the message commits without uploading", async () => {
    const res = await send({
      content: "",
      stagingKeys: [
        "staging/messages/photo.jpg",
        "staging/messages/second.png",
      ],
    });

    expect(res.status).toBe(201);
    expect(messageService.createMessage).toHaveBeenCalledWith(
      1,
      SENDER.userId,
      "",
      [
        { url: "messages/photo.webp", type: "image" },
        { url: "messages/second.webp", type: "image" },
      ],
      "text",
      {
        pendingImageUploads: [
          {
            stagingKey: "staging/messages/photo.jpg",
            s3Key: "messages/photo.webp",
          },
          {
            stagingKey: "staging/messages/second.png",
            s3Key: "messages/second.webp",
          },
        ],
      },
    );
    expect(enqueueMessageUploadImages).toHaveBeenCalledTimes(1);
    expect(enqueueMessageUploadImages).toHaveBeenCalledWith({
      messageId: 1,
      files: [
        {
          stagingKey: "staging/messages/photo.jpg",
          s3Key: "messages/photo.webp",
        },
        {
          stagingKey: "staging/messages/second.png",
          s3Key: "messages/second.webp",
        },
      ],
    });
    expect(defaultImageStorage.upload).not.toHaveBeenCalled();
  });
});

it.each([
  ["staging/posts/photo.jpg"],
  ["messages/photo.jpg"],
  ["staging/messages/../photo.jpg"],
  ["staging/messages/nested/photo.jpg"],
  ["staging/messages/photo.jpg?other"],
  Array.from({ length: 11 }, (_, i) => `staging/messages/${i}.jpg`),
])("rejects invalid message staging keys: %j", async (...keys) => {
  const res = await send({ stagingKeys: keys });
  expect(res.status).toBe(400);
  expect(res.body.code).toBe("INVALID_REQUEST");
  expect(messageService.createMessage).not.toHaveBeenCalled();
  expect(enqueueMessageUploadImages).not.toHaveBeenCalled();
});

it("does not enqueue images if creating the message fails", async () => {
  jest
    .mocked(messageService.createMessage)
    .mockRejectedValueOnce(new Error("DB unavailable"));
  const res = await send({ stagingKeys: ["staging/messages/photo.jpg"] });
  expect(res.status).toBe(500);
  expect(enqueueMessageUploadImages).not.toHaveBeenCalled();
  expect(defaultImageStorage.upload).not.toHaveBeenCalled();
});

it("queues nothing for a text-only message", async () => {
  const res = await send({});
  expect(res.status).toBe(201);
  expect(enqueueMessageUploadImages).not.toHaveBeenCalled();
});

it("issues message-scoped presigned upload URLs", async () => {
  const res = await request(makeApp())
    .post("/api/messages/presigned-urls")
    .send({
      files: [{ filename: "photo.jpg", contentType: "image/jpeg", size: 1024 }],
    });
  expect(res.status).toBe(200);
  expect(res.body.urls).toEqual([
    {
      stagingKey: expect.stringMatching(/^staging\/messages\/[\w.-]+$/),
      presignedUrl: "https://staging.test/upload",
    },
  ]);
  expect(defaultImageStorage.getPresignedUploadUrl).toHaveBeenCalledWith(
    res.body.urls[0].stagingKey,
    "image/jpeg",
    300,
    1024,
  );
});

it("does not enqueue or upload images if creating the conversation fails", async () => {
  jest
    .mocked(messageService.getConversationId)
    .mockRejectedValueOnce(new Error("DB unavailable"));
  const res = await send({ stagingKeys: ["staging/messages/photo.jpg"] });
  expect(res.status).toBe(500);
  expect(messageService.createMessage).not.toHaveBeenCalled();
  expect(enqueueMessageUploadImages).not.toHaveBeenCalled();
  expect(defaultImageStorage.upload).not.toHaveBeenCalled();
});

it.each([
  {},
  { files: [] },
  { files: [{ filename: "photo.txt", contentType: "text/plain" }] },
  {
    files: Array.from({ length: 11 }, () => ({
      filename: "photo.jpg",
      contentType: "image/jpeg",
    })),
  },
])("rejects malformed message presigning requests: %j", async (body) => {
  const res = await request(makeApp())
    .post("/api/messages/presigned-urls")
    .send(body);
  expect(res.status).toBe(400);
  expect(res.body.code).toBe("INVALID_REQUEST");
  expect(defaultImageStorage.getPresignedUploadUrl).not.toHaveBeenCalled();
});

it("keeps a committed message successful when image enqueue fails", async () => {
  jest
    .mocked(enqueueMessageUploadImages)
    .mockRejectedValueOnce(new Error("queue offline"));
  const res = await send({ stagingKeys: ["staging/messages/photo.jpg"] });
  expect(res.status).toBe(201);
  expect(messageService.createMessage).toHaveBeenCalledTimes(1);
  expect(messageService.createMessage).toHaveBeenCalledWith(
    1,
    SENDER.userId,
    "hi",
    [{ url: "messages/photo.webp", type: "image" }],
    "text",
    {
      pendingImageUploads: [
        {
          stagingKey: "staging/messages/photo.jpg",
          s3Key: "messages/photo.webp",
        },
      ],
    },
  );
});

it("rejects message upload authorization above 10 MB", async () => {
  const res = await request(makeApp())
    .post("/api/messages/presigned-urls")
    .send({
      files: [
        {
          filename: "large.jpg",
          contentType: "image/jpeg",
          size: 10 * 1024 * 1024 + 1,
        },
      ],
    });
  expect(res.status).toBe(400);
  expect(res.body.code).toBe("INVALID_REQUEST");
  expect(defaultImageStorage.getPresignedUploadUrl).not.toHaveBeenCalled();
});
it("requires an upload byte length before authorizing message uploads", async () => {
  const res = await request(makeApp())
    .post("/api/messages/presigned-urls")
    .send({ files: [{ filename: "photo.jpg", contentType: "image/jpeg" }] });
  expect(res.status).toBe(400);
  expect(defaultImageStorage.getPresignedUploadUrl).not.toHaveBeenCalled();
});

it.each([0, -1, 1.5, 10485761])(
  "rejects invalid upload byte length %s",
  async (size) => {
    const res = await request(makeApp())
      .post("/api/messages/presigned-urls")
      .send({
        files: [{ filename: "photo.jpg", contentType: "image/jpeg", size }],
      });
    expect(res.status).toBe(400);
    expect(defaultImageStorage.getPresignedUploadUrl).not.toHaveBeenCalled();
  },
);
it("authorizes an image at the exact 10 MiB boundary", async () => {
  const res = await request(makeApp())
    .post("/api/messages/presigned-urls")
    .send({
      files: [
        { filename: "photo.jpg", contentType: "image/jpeg", size: 10485760 },
      ],
    });
  expect(res.status).toBe(200);
  expect(defaultImageStorage.getPresignedUploadUrl).toHaveBeenCalledWith(
    res.body.urls[0].stagingKey,
    "image/jpeg",
    300,
    10485760,
  );
});

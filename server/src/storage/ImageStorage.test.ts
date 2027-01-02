import { Readable } from "node:stream";
import {
  HeadObjectCommand,
  NotFound,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { MAX_IMAGE_UPLOAD_BYTES } from "../queue/concurrency";
import {
  defaultImageStorage,
  InMemoryImageStorage,
  S3ImageStorage,
} from "./ImageStorage";

describe("ImageStorage Module Tests", () => {
  describe("InMemoryImageStorage", () => {
    const storage = new InMemoryImageStorage("https://cdn.megaweaving.net");

    it("reports whether an image exists, including after deletion", async () => {
      await expect(storage.exists("posts/missing.webp")).resolves.toBe(false);
      const { key } = await storage.upload(
        Buffer.from("image"),
        "posts",
        "exists.webp",
      );

      await expect(storage.exists(key)).resolves.toBe(true);
      await storage.delete([key]);
      await expect(storage.exists(key)).resolves.toBe(false);
    });

    it("should store buffer in memory and resolve original URL", async () => {
      const buffer = Buffer.from("fake-image-content");
      const { key, url } = await storage.upload(buffer, "posts", "test-1.webp");

      expect(key).toBe("posts/test-1.webp");
      expect(url).toBe("https://cdn.megaweaving.net/posts/test-1.webp");
      expect(storage.hasFile(key)).toBe(true);
    });

    it("should correctly resolve thumb, medium, and original variants", () => {
      const key = "posts/sub/photo.jpg";

      expect(storage.getUrl(key, "original")).toBe(
        "https://cdn.megaweaving.net/posts/sub/photo.jpg",
      );
      expect(storage.getUrl(key, "thumb")).toBe(
        "https://cdn.megaweaving.net/thumbnails/posts/thumb/sub/photo.webp",
      );
      expect(storage.getUrl(key, "medium")).toBe(
        "https://cdn.megaweaving.net/thumbnails/posts/medium/sub/photo.webp",
      );
    });

    it("should delete in-memory files", async () => {
      const buffer = Buffer.from("delete-me");
      const { key } = await storage.upload(buffer, "avatars", "user-1.jpg");

      expect(storage.hasFile(key)).toBe(true);
      await storage.delete([key]);
      expect(storage.hasFile(key)).toBe(false);
    });

    it("should generate mock presigned upload URL and retrieve buffer", async () => {
      const stagingKey = "staging/posts/mock-id.jpg";
      const presignedUrl = await storage.getPresignedUploadUrl(
        stagingKey,
        "image/jpeg",
      );
      expect(presignedUrl).toBe(
        `https://cdn.megaweaving.net/mock-upload/${stagingKey}`,
      );

      storage.setFile(stagingKey, Buffer.from("raw-image-bytes"));
      const retrieved = await storage.getObjectBuffer(stagingKey);
      expect(retrieved.toString()).toBe("raw-image-bytes");
    });
  });

  describe("S3ImageStorage.exists", () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("checks for the final image in the main bucket", async () => {
      jest.replaceProperty(process, "env", {
        ...process.env,
        BUCKET_NAME: "main-bucket",
        STAGING_BUCKET_NAME: "staging-bucket",
      });
      const send = jest
        .spyOn(S3Client.prototype, "send")
        .mockResolvedValue({} as never);
      const storage = new S3ImageStorage();

      await expect(storage.exists("posts/image.webp")).resolves.toBe(true);
      expect(send).toHaveBeenCalledWith(expect.any(HeadObjectCommand));
      expect(send.mock.calls[0][0].input).toEqual({
        Bucket: "main-bucket",
        Key: "posts/image.webp",
      });
    });

    it.each([
      ["NotFound", new NotFound({ message: "Missing image", $metadata: {} })],
      [
        "HTTP 404",
        new S3ServiceException({
          name: "UnknownError",
          message: "Missing image",
          $fault: "client",
          $metadata: { httpStatusCode: 404 },
        }),
      ],
    ])("returns false when HeadObject reports %s", async (_, error) => {
      jest.spyOn(S3Client.prototype, "send").mockRejectedValue(error as never);

      await expect(
        new S3ImageStorage().exists("posts/missing.webp"),
      ).resolves.toBe(false);
    });

    it.each([
      [
        "access denied",
        new S3ServiceException({
          name: "AccessDenied",
          message: "Access denied",
          $fault: "client",
          $metadata: { httpStatusCode: 403 },
        }),
      ],
      ["connection failed", new Error("Connection failed")],
    ])("rethrows HeadObject failures: %s", async (_, error) => {
      jest.spyOn(S3Client.prototype, "send").mockRejectedValue(error as never);

      await expect(
        new S3ImageStorage().exists("posts/image.webp"),
      ).rejects.toBe(error);
    });
  });

  describe("S3ImageStorage URL resolution matching client imageUtils", () => {
    it("should return empty string for null or undefined key", () => {
      expect(defaultImageStorage.getUrl(null)).toBe("");
      expect(defaultImageStorage.getUrl(undefined)).toBe("");
    });
  });
});

describe("bounded image downloads", () => {
  afterEach(() => jest.restoreAllMocks());
  it("rejects an oversized declared object before buffering its body", async () => {
    const body = Readable.from([Buffer.alloc(5)]);
    const consume = jest.fn();
    Object.assign(body, { transformToByteArray: consume });
    jest
      .spyOn(S3Client.prototype, "send")
      .mockResolvedValue({ ContentLength: 5, Body: body } as never);
    await expect(
      new S3ImageStorage().getObjectBuffer("staging/messages/large", 4),
    ).rejects.toThrow("exceeds");
    expect(body.destroyed).toBe(true);
    expect(consume).not.toHaveBeenCalled();
  });
  it.each([undefined, 1])(
    "caps streamed bytes even when ContentLength is %s",
    async (ContentLength) => {
      const body = Readable.from([
        Buffer.alloc(3),
        Buffer.alloc(3),
        Buffer.alloc(3),
      ]);
      Object.assign(body, {
        transformToByteArray: async () => new Uint8Array(9),
      });
      jest
        .spyOn(S3Client.prototype, "send")
        .mockResolvedValue({ ContentLength, Body: body } as never);
      await expect(
        new S3ImageStorage().getObjectBuffer("staging/messages/large", 4),
      ).rejects.toThrow("exceeds");
      expect(body.destroyed).toBe(true);
    },
  );
  it("assembles a valid body up to the exact limit", async () => {
    const body = Readable.from([Buffer.from("ab"), Buffer.from("cd")]);
    jest
      .spyOn(S3Client.prototype, "send")
      .mockResolvedValue({ ContentLength: 4, Body: body } as never);
    await expect(
      new S3ImageStorage().getObjectBuffer("staging/messages/ok", 4),
    ).resolves.toEqual(Buffer.from("abcd"));
  });
});

it("reads a staging object's size from the staging bucket without downloading it", async () => {
  jest.replaceProperty(process, "env", {
    ...process.env,
    BUCKET_NAME: "main-bucket",
    STAGING_BUCKET_NAME: "staging-bucket",
  });
  const send = jest
    .spyOn(S3Client.prototype, "send")
    .mockResolvedValue({ ContentLength: 5 } as never);
  try {
    await expect(
      new S3ImageStorage().getObjectSize("staging/posts/photo.jpg"),
    ).resolves.toBe(5);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.any(HeadObjectCommand));
    expect(send.mock.calls[0][0].input).toEqual({
      Bucket: "staging-bucket",
      Key: "staging/posts/photo.jpg",
    });
  } finally {
    jest.restoreAllMocks();
  }
});

it("signs no upload above 10 MB", async () => {
  await expect(
    new S3ImageStorage().getPresignedUploadUrl(
      "staging/posts/photo.jpg",
      "image/jpeg",
      300,
      MAX_IMAGE_UPLOAD_BYTES + 1,
    ),
  ).rejects.toThrow("exceeds");
});

it("signs the exact byte length and content type in message upload authorization", async () => {
  jest.replaceProperty(process, "env", {
    ...process.env,
    BUCKET_REGION: "us-east-1",
    ACCESS_KEY: "test-key",
    SECRET_ACCESS_KEY: "test-secret",
    STAGING_BUCKET_NAME: "staging-bucket",
  });
  try {
    const storage = new S3ImageStorage();
    const url = new URL(
      await storage.getPresignedUploadUrl(
        "staging/messages/photo",
        "image/jpeg",
        300,
        1024,
      ),
    );
    expect(url.searchParams.get("X-Amz-SignedHeaders")?.split(";")).toEqual(
      expect.arrayContaining(["content-length", "content-type"]),
    );
    const other = new URL(
      await storage.getPresignedUploadUrl(
        "staging/messages/photo",
        "image/jpeg",
        300,
        1025,
      ),
    );
    expect(url.searchParams.get("X-Amz-Signature")).not.toBe(
      other.searchParams.get("X-Amz-Signature"),
    );
  } finally {
    jest.restoreAllMocks();
  }
});

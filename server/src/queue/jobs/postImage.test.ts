jest.mock("../../utils/db", () => ({
  __esModule: true,
  default: { execute: jest.fn().mockResolvedValue([{}]) },
}));
import sharp from "sharp";
import { UnrecoverableError, type Job } from "bullmq";
import { defaultImageStorage } from "../../storage/ImageStorage";
import { MAX_IMAGE_UPLOAD_BYTES } from "../concurrency";
import {
  processMessageUploadImages,
  MessageUploadImageJobData,
  processPostUploadImages,
  PostUploadImageJobData,
} from "./postImage";

jest.mock("../../storage/ImageStorage", () => ({
  defaultImageStorage: {
    getObjectSize: jest.fn(),
    getObjectBuffer: jest.fn(),
    upload: jest.fn(),
    delete: jest.fn(),
    exists: jest.fn(),
  },
}));

const storage = defaultImageStorage as jest.Mocked<typeof defaultImageStorage>;

function makeJob(count: number): Job<PostUploadImageJobData> {
  return {
    data: {
      postId: 1,
      files: Array.from({ length: count }, (_, i) => ({
        s3Key: `posts/1/image-${i}.webp`,
        stagingKey: `staging/posts/1-${i}.jpg`,
      })),
    },
    log: jest.fn().mockResolvedValue(0),
  } as unknown as Job<PostUploadImageJobData>;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("processPostUploadImages", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    storage.upload.mockResolvedValue(undefined as never);
    storage.delete.mockResolvedValue(undefined as never);
    storage.exists.mockResolvedValue(false);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("completes a retry when an image is already uploaded and processes the remaining images", async () => {
    const job = makeJob(5);
    storage.getObjectBuffer.mockImplementation(async (key) => {
      if (key === "staging/posts/1-0.jpg") throw new Error("No such key");
      return Buffer.from("not-an-image");
    });
    storage.exists.mockResolvedValue(true);

    await expect(processPostUploadImages(job)).resolves.toBeUndefined();

    expect(storage.exists).toHaveBeenCalledTimes(1);
    expect(storage.exists).toHaveBeenCalledWith("posts/1/image-0.webp");
    expect(
      storage.upload.mock.calls
        .map(([, folder, name]) => `${folder}/${name}`)
        .sort(),
    ).toEqual([
      "posts/1/image-1.webp",
      "posts/1/image-2.webp",
      "posts/1/image-3.webp",
      "posts/1/image-4.webp",
    ]);
    expect(storage.delete.mock.calls.map(([keys]) => keys[0]).sort()).toEqual([
      "staging/posts/1-1.jpg",
      "staging/posts/1-2.jpg",
      "staging/posts/1-3.jpg",
      "staging/posts/1-4.jpg",
    ]);
    expect(job.log).toHaveBeenCalledWith(
      expect.stringContaining("already uploaded"),
    );
  });

  it("uploads every image and deletes its staging object", async () => {
    storage.getObjectBuffer.mockResolvedValue(Buffer.from("not-an-image"));

    await processPostUploadImages(makeJob(5));

    expect(
      storage.upload.mock.calls
        .map(([, folder, name]) => `${folder}/${name}`)
        .sort(),
    ).toEqual([0, 1, 2, 3, 4].map((i) => `posts/1/image-${i}.webp`));
    expect(storage.delete.mock.calls.map(([keys]) => keys[0]).sort()).toEqual(
      [0, 1, 2, 3, 4].map((i) => `staging/posts/1-${i}.jpg`),
    );
    expect(storage.exists).not.toHaveBeenCalled();
  });

  it("rejects with the staging error when neither the staging nor final image exists", async () => {
    const stagingError = new Error("No such key");
    storage.getObjectBuffer.mockRejectedValue(stagingError);
    storage.exists.mockResolvedValue(false);

    await expect(processPostUploadImages(makeJob(1))).rejects.toBe(
      stagingError,
    );

    expect(storage.exists).toHaveBeenCalledWith("posts/1/image-0.webp");
    expect(storage.upload).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("rejects when checking for an already uploaded image fails", async () => {
    const storageError = new Error("S3 unavailable");
    storage.getObjectBuffer.mockRejectedValue(new Error("No such key"));
    storage.exists.mockRejectedValue(storageError);

    await expect(processPostUploadImages(makeJob(1))).rejects.toBe(
      storageError,
    );

    expect(storage.upload).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("does not skip a failed upload when the staging image was read successfully", async () => {
    const uploadError = new Error("Upload failed");
    storage.getObjectBuffer.mockResolvedValue(Buffer.from("not-an-image"));
    storage.upload.mockRejectedValue(uploadError);
    storage.exists.mockResolvedValue(true);

    await expect(processPostUploadImages(makeJob(1))).rejects.toBe(uploadError);

    //* An error would alert although the job is tried again; the worker decides that
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("posts/1/image-0.webp"),
      uploadError,
    );
    expect(console.error).not.toHaveBeenCalled();

    expect(storage.exists).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("processes images of one job concurrently, up to three at a time", async () => {
    let active = 0;
    let peak = 0;
    storage.getObjectBuffer.mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await delay(20);
      active--;
      return Buffer.from("not-an-image");
    });

    await processPostUploadImages(makeJob(5));

    expect(peak).toBe(3);
  });

  it.each(["posts/someone-else.webp", "thumbnails/x.webp", "../x"])(
    "refuses the key %s, which is not in staging, without reading or deleting it",
    async (stagingKey) => {
      const job = makeJob(1);
      job.data.files[0].stagingKey = stagingKey;
      storage.getObjectBuffer.mockResolvedValue(Buffer.from("not-an-image"));

      await expect(processPostUploadImages(job)).rejects.toThrow(
        "Not a staging key",
      );

      expect(storage.getObjectBuffer).not.toHaveBeenCalled();
      expect(storage.upload).not.toHaveBeenCalled();
      expect(storage.delete).not.toHaveBeenCalled();
    },
  );

  it("finishes the other images before failing the job for a retry", async () => {
    storage.getObjectBuffer.mockImplementation(async (key: string) => {
      if (key.endsWith("-0.jpg")) throw new Error("S3 unavailable");
      await delay(20);
      return Buffer.from("not-an-image");
    });

    await expect(processPostUploadImages(makeJob(3))).rejects.toThrow(
      "S3 unavailable",
    );
    expect(storage.upload).toHaveBeenCalledTimes(2);
  });

  it("deletes a staging object over 10 MB without downloading it, and uploads the others", async () => {
    storage.getObjectSize.mockImplementation(async (key) =>
      key === "staging/posts/1-0.jpg" ? MAX_IMAGE_UPLOAD_BYTES + 1 : 1024,
    );
    storage.getObjectBuffer.mockResolvedValue(Buffer.from("not-an-image"));

    //* Its staging object is gone, so another attempt could not succeed
    await expect(processPostUploadImages(makeJob(2))).rejects.toThrow(
      UnrecoverableError,
    );

    expect(storage.getObjectBuffer.mock.calls).toEqual([
      ["staging/posts/1-1.jpg", MAX_IMAGE_UPLOAD_BYTES],
    ]);
    expect(storage.upload.mock.calls.map(([, , name]) => name)).toEqual([
      "1/image-1.webp",
    ]);
    expect(storage.delete).toHaveBeenCalledWith(["staging/posts/1-0.jpg"]);
  });

  it("downloads an image of exactly 10 MB", async () => {
    storage.getObjectSize.mockResolvedValue(MAX_IMAGE_UPLOAD_BYTES);
    storage.getObjectBuffer.mockResolvedValue(Buffer.from("not-an-image"));

    await processPostUploadImages(makeJob(1));

    expect(storage.upload).toHaveBeenCalledTimes(1);
  });

  it("still retries the job for another image's temporary failure", async () => {
    const outage = new Error("S3 unavailable");
    storage.getObjectSize.mockImplementation(async (key) => {
      if (key === "staging/posts/1-0.jpg") return MAX_IMAGE_UPLOAD_BYTES + 1;
      throw outage;
    });

    await expect(processPostUploadImages(makeJob(2))).rejects.toBe(outage);
  });
});

describe("message image jobs", () => {
  const messageJob = () =>
    ({
      data: {
        messageId: 12,
        files: [
          {
            stagingKey: "staging/messages/photo.jpg",
            s3Key: "messages/photo.webp",
          },
        ],
      },
      log: jest.fn().mockResolvedValue(0),
    }) as unknown as Job<MessageUploadImageJobData>;

  beforeEach(() => {
    jest.resetAllMocks();
    storage.delete.mockResolvedValue(undefined);
    storage.exists.mockResolvedValue(false);
  });

  it("converts staged JPEG bytes to WebP and removes staging after uploading", async () => {
    const jpeg = await sharp({
      create: { width: 3, height: 2, channels: 3, background: "red" },
    })
      .jpeg()
      .toBuffer();
    storage.getObjectBuffer.mockResolvedValue(jpeg);
    await processMessageUploadImages(messageJob());
    expect(storage.getObjectBuffer).toHaveBeenCalledWith(
      "staging/messages/photo.jpg",
      10485760,
    );
    const [buffer, folder, filename, contentType] =
      storage.upload.mock.calls[0];
    expect((await sharp(buffer).metadata()).format).toBe("webp");
    expect([folder, filename, contentType]).toEqual([
      "messages",
      "photo.webp",
      "image/webp",
    ]);
    expect(storage.delete).toHaveBeenCalledWith(["staging/messages/photo.jpg"]);
  });

  it("deletes a staged attachment over 10 MB without downloading it", async () => {
    storage.getObjectSize.mockResolvedValue(MAX_IMAGE_UPLOAD_BYTES + 1);
    await expect(processMessageUploadImages(messageJob())).rejects.toThrow(
      UnrecoverableError,
    );
    expect(storage.getObjectBuffer).not.toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledWith(["staging/messages/photo.jpg"]);
  });

  it("keeps invalid image bytes in staging for a retry instead of publishing mislabeled WebP", async () => {
    storage.getObjectBuffer.mockResolvedValue(Buffer.from("not an image"));
    await expect(processMessageUploadImages(messageJob())).rejects.toThrow();
    expect(storage.upload).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("completes a retry when staging is gone and the final image already exists", async () => {
    storage.getObjectBuffer.mockRejectedValue(new Error("No such key"));
    storage.exists.mockResolvedValue(true);
    await expect(
      processMessageUploadImages(messageJob()),
    ).resolves.toBeUndefined();
    expect(storage.exists).toHaveBeenCalledWith("messages/photo.webp");
    expect(storage.upload).not.toHaveBeenCalled();
  });
});

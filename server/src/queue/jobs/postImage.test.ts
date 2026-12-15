import type { Job } from "bullmq";
import { defaultImageStorage } from "../../storage/ImageStorage";
import { processPostUploadImages, PostUploadImageJobData } from "./postImage";

jest.mock("../../storage/ImageStorage", () => ({
  defaultImageStorage: {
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
});

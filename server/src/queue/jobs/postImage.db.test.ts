import type { Job } from "bullmq";
import dbPool from "../../utils/db";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import { createPost, createUser } from "../../testUtils/db/fixtures";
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

const storage = jest.mocked(defaultImageStorage);
const imageKey = "posts/image.webp";

function retryJob(postId: number): Job<PostUploadImageJobData> {
  return {
    data: {
      postId,
      reconcileAttempts: 1,
      files: [{ s3Key: imageKey, stagingKey: "staging/image" }],
    },
    log: jest.fn().mockResolvedValue(0),
  } as unknown as Job<PostUploadImageJobData>;
}

beforeEach(async () => {
  await resetDb();
  jest.resetAllMocks();
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  storage.getObjectBuffer.mockResolvedValue(Buffer.from("not-an-image"));
  storage.upload.mockResolvedValue({
    key: imageKey,
    url: "https://images.test/image.webp",
  });
  storage.delete.mockResolvedValue(undefined);
  storage.exists.mockResolvedValue(false);
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

it("does not upload an image removed while a reconciliation retry reads staging", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });
  storage.getObjectBuffer.mockImplementation(async () => {
    await dbPool.execute("DELETE FROM images WHERE post_id = ?", [post.id]);
    return Buffer.from("not-an-image");
  });

  await expect(
    processPostUploadImages(retryJob(post.id)),
  ).resolves.toBeUndefined();

  expect(storage.getObjectBuffer).toHaveBeenCalledWith("staging/image");
  expect(storage.upload).not.toHaveBeenCalled();
});

it("uploads and cleans staging for a retained image in a reconciliation retry", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });

  await processPostUploadImages(retryJob(post.id));

  expect(storage.upload).toHaveBeenCalledWith(
    Buffer.from("not-an-image"),
    "posts",
    "image.webp",
    "image/webp",
  );
  expect(storage.delete).toHaveBeenCalledWith(["staging/image"]);
});

it("does not upload a reconciliation retry after its post is soft-deleted", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });
  await dbPool.execute("UPDATE posts SET deleted_at = NOW() WHERE id = ?", [
    post.id,
  ]);

  await expect(
    processPostUploadImages(retryJob(post.id)),
  ).resolves.toBeUndefined();

  expect(storage.upload).not.toHaveBeenCalled();
});

it("does not upload a reconciliation retry for a key associated only with another post", async () => {
  const author = await createUser("author");
  const post = await createPost(author);
  await createPost(author, { imageKeys: [imageKey] });

  await expect(
    processPostUploadImages(retryJob(post.id)),
  ).resolves.toBeUndefined();

  expect(storage.upload).not.toHaveBeenCalled();
  expect(storage.delete).not.toHaveBeenCalledWith([imageKey]);
});

it("removes the uploaded object when an edit removes the image during upload", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });
  storage.upload.mockImplementation(async () => {
    await dbPool.execute("DELETE FROM images WHERE post_id = ?", [post.id]);
    return { key: imageKey, url: "https://images.test/image.webp" };
  });

  await processPostUploadImages(retryJob(post.id));

  expect(storage.upload).toHaveBeenCalledTimes(1);
  expect(storage.delete).toHaveBeenCalledWith([imageKey]);
  expect(storage.delete).toHaveBeenCalledWith(["staging/image"]);
});

it("retries failed orphan cleanup without uploading the removed image again", async () => {
  const author = await createUser("author");
  const post = await createPost(author, { imageKeys: [imageKey] });
  const job = retryJob(post.id);
  storage.upload.mockImplementation(async () => {
    await dbPool.execute("DELETE FROM images WHERE post_id = ?", [post.id]);
    return { key: imageKey, url: "https://images.test/image.webp" };
  });
  storage.exists.mockResolvedValueOnce(true).mockResolvedValue(false);

  await expect(processPostUploadImages(job)).rejects.toThrow(
    "Removed image still exists after cleanup",
  );
  await expect(processPostUploadImages(job)).resolves.toBeUndefined();

  expect(storage.upload).toHaveBeenCalledTimes(1);
  expect(storage.delete.mock.calls).toEqual([[[imageKey]], [[imageKey]]]);
});

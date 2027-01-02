import sharp from "sharp";
import { Job, UnrecoverableError } from "bullmq";
import type { RowDataPacket } from "mysql2/promise";
import dbPool from "../../utils/db";
import { defaultImageStorage } from "../../storage/ImageStorage";
import {
  POST_IMAGES_IN_PARALLEL_PER_JOB,
  MAX_IMAGE_UPLOAD_BYTES,
} from "../concurrency";

export interface PostUploadImageJobData {
  postId: number;
  // Includes one reserved attempt while reconcileAttemptPending is true.
  reconcileAttempts?: number;
  reconcileAttemptPending?: boolean;
  cleanupFiles?: PostUploadImageJobData["files"];
  files: Array<{
    s3Key: string;
    stagingKey: string;
  }>;
}

export interface MessageUploadImageJobData {
  messageId: number;
  files: PostUploadImageJobData["files"];
}

export interface PostDeleteImageJobData {
  s3Keys: string[];
}

export async function processPostUploadImages(
  job: Job<PostUploadImageJobData>,
): Promise<void> {
  if (job.data.reconcileAttemptPending) {
    const startedData = { ...job.data };
    delete startedData.reconcileAttemptPending;
    // Acknowledge execution before any storage work. Failed requeues keep this reservation.
    await job.updateData(startedData);
  }
  const { postId, files } = job.data;
  const startMsg = `🖼️ [Worker] Processing ${files.length} image WebP compress & S3 uploads for post #${postId}`;
  console.log(startMsg);
  await job.log(startMsg);

  const results: PromiseSettledResult<void>[] = [];
  // Persisted cleanup does not need staging objects or another upload attempt.
  // A cleanup failure must not consume the retained images' chance to upload.
  for (const file of job.data.cleanupFiles ?? []) {
    try {
      if ((await activeImagePostIds(file.s3Key)).length === 0) {
        await removeOrphanedRetryImage(file.s3Key);
      }
    } catch (error) {
      results.push({ status: "rejected", reason: error });
    }
  }

  // 每張圖的 S3 下載 / 上傳 / 刪除彼此獨立；同時處理數張，讓一張等待 S3 時另一張使用 CPU
  for (let i = 0; i < files.length; i += POST_IMAGES_IN_PARALLEL_PER_JOB) {
    const batch = files.slice(i, i + POST_IMAGES_IN_PARALLEL_PER_JOB);
    results.push(
      ...(await Promise.allSettled(
        batch.map((file) => processStagedImage(job, file)),
      )),
    );
  }
  // 等所有圖片結束後才拋出，避免 BullMQ retry 時仍有上一輪的上傳在進行
  throwFailure(results);

  const finishMsg = `✅ [Worker] S3 upload finished for post #${postId}`;
  console.log(finishMsg);
  await job.log(finishMsg);
}

/** Message attachments share the image worker and its bounded storage concurrency. */
export async function processMessageUploadImages(
  job: Job<MessageUploadImageJobData>,
): Promise<void> {
  const results: PromiseSettledResult<void>[] = [];
  for (
    let i = 0;
    i < job.data.files.length;
    i += POST_IMAGES_IN_PARALLEL_PER_JOB
  ) {
    results.push(
      ...(await Promise.allSettled(
        job.data.files
          .slice(i, i + POST_IMAGES_IN_PARALLEL_PER_JOB)
          .map((file) => processStagedImage(job, file)),
      )),
    );
  }
  throwFailure(results);
  await dbPool.execute(
    "UPDATE messages SET metadata = JSON_REMOVE(metadata, '$.pendingImageUploads') WHERE id = ?",
    [job.data.messageId],
  );
}

/** A temporary failure wins over an unrecoverable one, which would stop BullMQ from retrying it. */
function throwFailure(results: PromiseSettledResult<void>[]): void {
  const reasons = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  );
  if (reasons.length === 0) return;
  throw (
    reasons.find((reason) => !(reason instanceof UnrecoverableError)) ??
    reasons[0]
  );
}

async function deleteStagingObject(
  job: Job<PostUploadImageJobData | MessageUploadImageJobData>,
  stagingKey: string,
): Promise<void> {
  await defaultImageStorage.delete([stagingKey]).catch((delErr) => {
    console.warn(`Failed to delete staging S3 file ${stagingKey}:`, delErr);
  });
  await job.log(`🗑️ [S3] Deleted staging file ${stagingKey}`);
}

async function processStagedImage(
  job: Job<PostUploadImageJobData | MessageUploadImageJobData>,
  file: PostUploadImageJobData["files"][number],
): Promise<void> {
  const postData = "postId" in job.data ? job.data : undefined;
  const segments = file.s3Key.split("/");
  const folder = segments[0];
  const fileName = segments.slice(1).join("/");

  try {
    // The storage adapter picks the bucket from this prefix: any other key names a live image,
    // which this job would copy and then delete.
    if (!file.stagingKey.startsWith("staging/")) {
      throw new Error(`Not a staging key: ${file.stagingKey}`);
    }

    if (
      postData &&
      (postData.reconcileAttempts ?? 0) > 0 &&
      (await skipRemovedRetryImage(postData.postId, file.s3Key))
    ) {
      // Skipped staging objects expire through the bucket's one-day lifecycle.
      await job.log(`Skipped removed image: ${file.s3Key}`);
      return;
    }

    // 1. 從 S3 Staging 下載原始檔案
    await job.log(
      `📥 [Worker] Fetching staging image from S3: ${file.stagingKey}`,
    );
    let rawBuffer: Buffer;
    try {
      const size = await defaultImageStorage.getObjectSize(file.stagingKey);
      if (size > MAX_IMAGE_UPLOAD_BYTES) {
        await deleteStagingObject(job, file.stagingKey);
        throw new UnrecoverableError(
          `Staging image is ${size} bytes, over the ${MAX_IMAGE_UPLOAD_BYTES} limit`,
        );
      }
      rawBuffer = await defaultImageStorage.getObjectBuffer(
        file.stagingKey,
        MAX_IMAGE_UPLOAD_BYTES,
      );
    } catch (stagingError) {
      if (stagingError instanceof UnrecoverableError) throw stagingError;
      // A previous attempt may have uploaded this image and deleted its staging object.
      if (await defaultImageStorage.exists(file.s3Key)) {
        await job.log(`✅ [S3] Image already uploaded: ${file.s3Key}`);
        return;
      }
      throw stagingError;
    }

    let uploadBuffer: Buffer;
    try {
      // 2. 讀取真實圖片 metadata（支援 iPhone raw/heic/jpeg/png 等格式）
      const meta = await sharp(rawBuffer).metadata();
      const isAlreadyOptimal =
        meta.format === "webp" &&
        (meta.width ?? Infinity) <= 1200 &&
        (meta.height ?? Infinity) <= 1200;

      if (isAlreadyOptimal) {
        uploadBuffer = rawBuffer;
        await job.log(
          `⚡ [sharp] Skipped compression (already WebP ${meta.width}×${meta.height})`,
        );
      } else {
        // 執行 resize + WebP 轉換
        const origSizeKB = (rawBuffer.length / 1024).toFixed(1);
        uploadBuffer = await sharp(rawBuffer)
          .resize(1200, 1200, {
            fit: "inside",
            withoutEnlargement: true,
          })
          .webp({ quality: 80 })
          .toBuffer();
        const compressedSizeKB = (uploadBuffer.length / 1024).toFixed(1);
        await job.log(
          `✅ [sharp] Compressed ${meta.format?.toUpperCase() ?? "unknown"} → WebP (${origSizeKB}KB → ${compressedSizeKB}KB)`,
        );
      }
    } catch (compressError) {
      // Chat attachments must never publish raw bytes as image/webp.
      if (!postData) throw compressError;
      const warnMsg = `⚠️ [Worker] sharp processing failed, uploading raw buffer`;
      console.warn(warnMsg, compressError);
      await job.log(warnMsg);
      uploadBuffer = rawBuffer;
    }

    // Reconciliation may have queued this retry before a later edit removed the image.
    // Recheck immediately before uploading, after staging reads and compression.
    if (
      postData &&
      (postData.reconcileAttempts ?? 0) > 0 &&
      (await skipRemovedRetryImage(postData.postId, file.s3Key))
    ) {
      await job.log(`Skipped removed image: ${file.s3Key}`);
      return;
    }

    // 3. 上傳正式 S3 物件
    await defaultImageStorage.upload(
      uploadBuffer,
      folder,
      fileName,
      "image/webp",
    );
    await job.log(`✅ [S3] Uploaded ${file.s3Key}`);

    // An edit may finish its own deletion while our upload is still in flight.
    if (
      postData &&
      (postData.reconcileAttempts ?? 0) > 0 &&
      (await activeImagePostIds(file.s3Key)).length === 0
    ) {
      await removeOrphanedRetryImage(file.s3Key);
      await job.log(`Deleted orphaned retry upload: ${file.s3Key}`);
    }

    // 4. 清理 S3 暫存原始檔
    await deleteStagingObject(job, file.stagingKey);
  } catch (uploadError) {
    const errMessage =
      uploadError instanceof Error ? uploadError.message : String(uploadError);
    const errMsg = `❌ [Worker] S3 upload failed for ${file.s3Key}: ${errMessage}`;
    // 整批只會拋出第一個失敗，所以每個檔案各記一筆警告；要不要告警由 worker 依剩餘次數決定
    console.warn(`[post-image] Upload of ${file.s3Key} failed:`, uploadError);
    await job.log(errMsg);
    throw uploadError; // 重新拋出錯誤讓 BullMQ 進行 Retry
  }
}

async function skipRemovedRetryImage(
  postId: number,
  s3Key: string,
): Promise<boolean> {
  const postIds = await activeImagePostIds(s3Key);
  if (postIds.includes(postId)) return false;
  // Preserve an object still referenced by another undeleted post.
  if (postIds.length === 0) await removeOrphanedRetryImage(s3Key);
  return true;
}

async function removeOrphanedRetryImage(s3Key: string): Promise<void> {
  await defaultImageStorage.delete([s3Key]);
  // The storage adapter logs some deletion failures instead of rejecting.
  if (await defaultImageStorage.exists(s3Key)) {
    throw new Error(`Removed image still exists after cleanup: ${s3Key}`);
  }
}

async function activeImagePostIds(s3Key: string): Promise<number[]> {
  const [images] = await dbPool.execute<
    (RowDataPacket & { post_id: number })[]
  >(
    `SELECT i.post_id FROM images i JOIN posts p ON p.id = i.post_id
     WHERE i.s3_key = ? AND p.deleted_at IS NULL`,
    [s3Key],
  );
  return images.map((image) => image.post_id);
}

export async function processPostDeleteImages(
  job: Job<PostDeleteImageJobData>,
): Promise<void> {
  const { s3Keys } = job.data;
  if (!s3Keys || s3Keys.length === 0) return;

  console.log(`🗑️ [Worker] Processing deletion of ${s3Keys.length} S3 files`);
  await defaultImageStorage.delete(s3Keys);
  console.log(`✅ [Worker] Deleted S3 files:`, s3Keys.join(", "));
}

import type { RowDataPacket } from "mysql2";
import dbPool from "../../utils/db";
import { reportFailure } from "../../utils/failureReporter";
import { enqueueMessageUploadImages } from "../queues";
import type { MessageUploadImageJobData } from "./postImage";

/** Repair the MySQL→BullMQ handoff, including crashes after the message commits. */
export async function processMessageImageReconciliation(
  enqueue: (
    data: MessageUploadImageJobData,
  ) => Promise<void> = enqueueMessageUploadImages,
): Promise<number> {
  let cursor = 0;
  let enqueued = 0;
  let failures = 0;
  for (;;) {
    const [rows] = await dbPool.execute<RowDataPacket[]>(
      `SELECT id, JSON_EXTRACT(metadata, '$.pendingImageUploads') AS files
       FROM messages
       WHERE id > ? AND created_at > NOW() - INTERVAL 20 HOUR
         AND JSON_LENGTH(JSON_EXTRACT(metadata, '$.pendingImageUploads')) > 0
       ORDER BY id LIMIT 100`,
      [cursor],
    );
    if (rows.length === 0) break;
    for (const row of rows) {
      cursor = Number(row.id);
      try {
        await enqueue({
          messageId: cursor,
          files: row.files as MessageUploadImageJobData["files"],
        });
        enqueued++;
      } catch (error) {
        failures++;
        reportFailure("QUEUE_ENQUEUE_FAILED", error, {
          queue: "post-image",
          messageId: cursor,
        });
      }
    }
  }
  if (failures > 0)
    throw new Error(`Message image handoff failed for ${failures} message(s)`);
  return enqueued;
}

import type { Job } from "bullmq";
import { deliverPush, type PushSource } from "../../services/push";

export type PushDeliveryJobData = PushSource;

export async function processPushDelivery(
  job: Job<PushDeliveryJobData>,
): Promise<void> {
  await deliverPush(job.data);
}

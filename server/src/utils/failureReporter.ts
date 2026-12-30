import { describeError, logger } from "./errorLog";

/** Reports work that failed after its caller was already answered. `context` must hold no personal data. */
export function reportFailure(
  event: string,
  error: unknown,
  context: Record<string, unknown>,
): void {
  //* The same S3 or Redis error in two queues is two failures
  const { queue, jobName } = context;
  const work = [queue, jobName].filter((name) => typeof name === "string");
  logger.error({
    event,
    ...describeError(event, error, work.join(" ")),
    context,
  });
}

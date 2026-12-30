import { describeError, logger } from "./errorLog";

/** Reports work that failed after its caller was already answered. `context` must hold no personal data. */
export function reportFailure(
  event: string,
  error: unknown,
  context: Record<string, unknown>,
): void {
  logger.error({ event, ...describeError(event, error), context });
}

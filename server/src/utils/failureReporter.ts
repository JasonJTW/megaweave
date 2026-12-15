type FailureReporter = (
  event: string,
  error: unknown,
  context: Record<string, unknown>,
) => void;

let reporter: FailureReporter | undefined;

export function setFailureReporter(next: FailureReporter | undefined): void {
  reporter = next;
}

/** Local structured logging is always available, even before an alert channel is configured. */
export function reportFailure(
  event: string,
  error: unknown,
  context: Record<string, unknown>,
): void {
  console.error(
    `[${event}] ${JSON.stringify({
      context,
      error:
        error instanceof Error
          ? { name: error.name, message: error.message, stack: error.stack }
          : error,
    })}`,
  );
  try {
    reporter?.(event, error, context);
  } catch {
    // Reporting a failure must never turn an already completed write into a failure.
  }
}

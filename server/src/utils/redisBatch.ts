/**
 * Bound each Redis fan-out below the client's 100-command queue cap, leaving
 * headroom for other work on the same client. Each callback sends at most one
 * command at a time. Results keep input order; callers handle per-item failures.
 */
export async function mapRedisInBatches<T, R>(
  values: readonly T[],
  run: (value: T) => Promise<R>,
): Promise<R[]> {
  const batchSize = 50;
  const results: R[] = [];
  for (let i = 0; i < values.length; i += batchSize) {
    results.push(
      ...(await Promise.all(values.slice(i, i + batchSize).map(run))),
    );
  }
  return results;
}

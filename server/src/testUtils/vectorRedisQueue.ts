/** Mimic node-redis counting both queued commands and commands awaiting replies. */
export function fakeVectorRedisQueue() {
  let inFlight = 0;
  return async <T>(run: () => T): Promise<T> => {
    if (inFlight >= 100) throw new Error("The queue is full");
    inFlight++;
    try {
      await new Promise((resolve) => setImmediate(resolve));
      return run();
    } finally {
      inFlight--;
    }
  };
}

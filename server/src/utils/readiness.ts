//* readiness.ts
//* Whether the API can do its work, unlike /health, which only says that the process runs
import { emailQueue } from "../queue/queues";
import dbPool from "./db";
import {
  cacheRedisClient,
  vectorRedisClient,
  type AppRedisClient,
} from "./redis";
import { withTimeout } from "./withTimeout";

const TIMEOUT_MS = 3000;

//* While it reconnects, a client keeps commands for later, and only so many
async function ping(client: AppRedisClient): Promise<unknown> {
  if (!client.isReady) throw new Error("Not connected");
  return client.ping();
}

const probes: Record<string, () => Promise<unknown>> = {
  //* A connection that died without saying so must not hold the probe forever
  database: () => dbPool.query({ sql: "SELECT 1", timeout: TIMEOUT_MS }),
  "redis-queue": () => emailQueue.getJobCounts("waiting"),
  "redis-cache": () => ping(cacheRedisClient),
  "redis-vector": () => ping(vectorRedisClient),
};

//* Without its server a client waits for a new connection instead of failing. The next check
//* joins that wait, or every check during an outage would add one
const running = new Map<string, Promise<unknown>>();

function probe(name: string): Promise<unknown> {
  let result = running.get(name);
  if (!result) {
    result = probes[name]().finally(() => running.delete(name));
    running.set(name, result);
  }
  return withTimeout(result, TIMEOUT_MS);
}

/** Names what the API needs and can't reach; empty when it is ready. Answers within seconds. */
export async function unreachableDependencies(): Promise<string[]> {
  const names = Object.keys(probes);
  const results = await Promise.allSettled(names.map(probe));
  return names.filter((_, i) => results[i].status === "rejected");
}

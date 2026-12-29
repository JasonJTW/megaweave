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

/** Names what the API needs and can't reach; empty when it is ready. Answers within seconds. */
export async function unreachableDependencies(): Promise<string[]> {
  const probes: Record<string, () => Promise<unknown>> = {
    database: () => dbPool.query("SELECT 1"),
    "redis-queue": () => emailQueue.getJobCounts("waiting"),
    "redis-cache": () => ping(cacheRedisClient),
    "redis-vector": () => ping(vectorRedisClient),
  };
  const names = Object.keys(probes);
  //* Without its server a client waits for a new connection instead of failing
  const results = await Promise.allSettled(
    names.map((name) => withTimeout(probes[name](), TIMEOUT_MS)),
  );
  return names.filter((_, i) => results[i].status === "rejected");
}

// Runtime checks of the Redis services in the production and development compose files.
// Run with DB_SCRIPTS_IT=1 node --test scripts/redis-persistence.test.mjs (needs Docker).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout } from "node:timers/promises";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PASSWORD = "redis-persistence-test";
const skip = process.env.DB_SCRIPTS_IT === "1" ? false : "set DB_SCRIPTS_IT=1 to run (needs Docker)";
const docker = (args, input) => spawnSync("docker", args, { input, encoding: "utf8", timeout: 120_000 });

function checked(args, input) {
  const result = docker(args, input);
  assert.equal(result.status, 0, result.error?.message ?? result.stderr + result.stdout);
  return result.stdout.trim();
}

function services(file) {
  // Compose parses command quoting and environment interpolation exactly as deployment does.
  // Do not load any real env files or inherit a production password.
  const result = spawnSync("docker", [
    "compose", "--env-file", "/dev/null", "-f", join(ROOT, file),
    "config", "--format", "json", "--no-env-resolution",
  ], { encoding: "utf8", env: { ...process.env, REDIS_PASSWORD: PASSWORD } });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).services;
}

async function fixture(t, service) {
  const data = mkdtempSync(join(tmpdir(), "redis-persistence-test-"));
  chmodSync(data, 0o777);
  const containers = new Set();
  t.after(() => {
    for (const id of containers) checked(["rm", "-f", id]);
    rmSync(data, { recursive: true, force: true });
  });
  const cli = (id, args, input, raw = false) => {
    const result = checked([
    "exec", ...(input === undefined ? [] : ["-i"]), id, "redis-cli", raw ? "--raw" : "--json", "-e", "--no-auth-warning",
    ...(service.command?.includes("--requirepass") || service.environment?.REDIS_ARGS?.includes("--requirepass")
      ? ["-a", PASSWORD] : []), ...args,
    ], input);
    return raw ? result : JSON.parse(result);
  };
  return {
    data,
    async start(config = service) {
      const args = ["run", "-d", "--network", "none", "-v", `${data}:/data`];
      if (config.environment?.REDIS_ARGS) args.push("-e", `REDIS_ARGS=${config.environment.REDIS_ARGS}`);
      args.push(config.image, ...(config.command ?? []));
      const id = checked(args);
      containers.add(id);
      for (let attempt = 0; attempt < 100; attempt++) {
        const ping = docker(["exec", id, "redis-cli", "--raw", "PING"]);
        // An authenticated instance returns NOAUTH here, which also proves Redis is ready.
        if (ping.status === 0 && /PONG|NOAUTH/.test(ping.stdout)) {
          return { id, redis: (args, input) => cli(id, args, input), redisRaw: (args) => cli(id, args, undefined, true) };
        }
        await setTimeout(100);
      }
      assert.fail(`Redis did not become ready: ${checked(["logs", id])}`);
    },
    stop(id) {
      checked(["stop", "-t", "10", id]);
      checked(["rm", id]);
      containers.delete(id);
    },
  };
}

function numDocs(instance) {
  // FT.INFO may include nan for unrelated statistics, which redis-cli --json emits as invalid JSON.
  const info = instance.redisRaw(["FT.INFO", "posts"]).split("\n");
  const index = info.indexOf("num_docs");
  assert.ok(index >= 0, "FT.INFO reports num_docs");
  return Number(info[index + 1]);
}

for (const file of ["docker-compose.yml", "docker-compose.dev.yml"]) {
  describe(file, { skip }, () => {
    it("queue keeps AOF with hourly RDB snapshots and no eviction", async (t) => {
      const instance = await fixture(t, services(file)["redis-queue"]);
      const { redis } = await instance.start();
      for (const [key, value] of Object.entries({
        appendonly: "yes", appendfsync: "everysec", save: "3600 1", "maxmemory-policy": "noeviction",
      })) assert.deepEqual(redis(["CONFIG", "GET", key]), { [key]: value });
    });

    it("vector upgrade retains existing RDB posts and their vector index", async (t) => {
      const service = services(file)["redis-vector"];
      const instance = await fixture(t, service);
      // origin/main's production REDIS_ARGS before #93: RDB only, same data directory.
      const previous = {
        image: service.image,
        environment: { REDIS_ARGS: `${file === "docker-compose.yml" ? `--requirepass ${PASSWORD} ` : ""}--dir /data --dbfilename dump.rdb --maxmemory 384mb --maxmemory-policy noeviction` },
      };
      const old = await instance.start(previous);
      assert.deepEqual(old.redis(["CONFIG", "GET", "appendonly"]), { appendonly: "no" });
      const vector = Buffer.alloc(8);
      vector.writeFloatLE(0.5, 0);
      vector.writeFloatLE(0.75, 4);
      for (const id of [1, 2, 3]) {
        old.redis(["-x", "HSET", `post:${id}`, "embedding"], vector);
      }
      old.redis(["FT.CREATE", "posts", "ON", "HASH", "PREFIX", "1", "post:", "SCHEMA", "embedding", "VECTOR", "HNSW", "6", "TYPE", "FLOAT32", "DIM", "2", "DISTANCE_METRIC", "COSINE"]);
      let count;
      for (let attempt = 0; attempt < 100; attempt++) {
        count = numDocs(old);
        if (Number(count) === 3) break;
        await setTimeout(100);
      }
      assert.equal(Number(count), 3, "the old vector index contains all three posts");
      old.redis(["SAVE"]);
      instance.stop(old.id);
      const current = await instance.start();
      for (const id of [1, 2, 3]) {
        assert.equal(current.redis(["EXISTS", `post:${id}`]), 1, `post:${id} survives the RDB-to-AOF upgrade`);
      }
      assert.equal(numDocs(current), Number(count));
      assert.match(current.redis(["INFO", "persistence"]), /^aof_enabled:1\r?$/m);
    });

    it("vector keeps RediSearch with AOF, hourly RDB snapshots and no eviction", async (t) => {
      const instance = await fixture(t, services(file)["redis-vector"]);
      const { redis } = await instance.start();
      for (const [key, value] of Object.entries({
        appendonly: "yes", appendfsync: "everysec", save: "3600 1", "maxmemory-policy": "noeviction",
      })) assert.deepEqual(redis(["CONFIG", "GET", key]), { [key]: value });
      assert.deepEqual(redis(["FT._LIST"]), []);
    });
  });
}

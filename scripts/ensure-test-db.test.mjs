// node --test scripts/ensure-test-db.test.mjs
// Runs ensure-test-db.sh with a fake `docker` on PATH that records its arguments.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = new URL("./ensure-test-db.sh", import.meta.url).pathname;
const COMPOSE = new URL("../docker-compose.dev.yml", import.meta.url).pathname;

function run(env, { dockerUp = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ensure-test-db-"));
  const bin = join(root, "bin");
  const calls = join(root, "calls.txt");
  mkdirSync(bin);
  // `docker info` reports the daemon state; every call is logged.
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh\nprintf '%s\\n' "docker $*" >> '${calls}'\n[ "$1" = info ] && exit ${dockerUp ? 0 : 1}\nexit 0\n`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  // A failing `open` keeps ensure-docker.sh from launching the real Docker Desktop on macOS.
  writeFileSync(join(bin, "open"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "open"), 0o755);
  const result = spawnSync("sh", [SCRIPT], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH}`, ...env },
  });
  const called = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
  return { status: result.status, called };
}

describe("ensure-test-db.sh", () => {
  it("starts only the mysql-test service when no TEST_DB_* override is set", () => {
    const { status, called } = run({});
    assert.equal(status, 0);
    assert.deepEqual(called, ["docker info", `docker compose -f ${COMPOSE} up -d --wait --no-recreate mysql-test`]);
  });

  it("does nothing when CI points TEST_DB_PORT at its own MySQL", () => {
    const { status, called } = run({ TEST_DB_PORT: "3306" });
    assert.equal(status, 0);
    assert.deepEqual(called, []);
  });

  it("does nothing when TEST_DB_HOST is set", () => {
    const { status, called } = run({ TEST_DB_HOST: "db.internal" });
    assert.equal(status, 0);
    assert.deepEqual(called, []);
  });

  it("fails without starting containers when Docker is not running", () => {
    const { status, called } = run({}, { dockerUp: false });
    assert.notEqual(status, 0);
    assert.ok(called.every((c) => c === "docker info"));
  });
});

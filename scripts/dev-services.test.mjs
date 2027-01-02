// node --test scripts/dev-services.test.mjs
// Dry-runs the dev-services Make targets (`make -n`) and checks the docker compose commands they run.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const ROOT = new URL("..", import.meta.url).pathname;

function commands(target) {
  const result = spawnSync("make", ["-n", "--no-print-directory", target], { cwd: ROOT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split("\n");
}

const composeCommands = (target) => commands(target).filter((line) => line.startsWith("docker compose"));

describe("make dev-services", () => {
  it("reuses running containers so it never cuts off another worktree's DB tests", () => {
    const [up, marker] = composeCommands("dev-services");
    assert.match(up, / up .*--no-recreate /);
    assert.match(marker, / run --rm dev-marker$/);
  });

  it("migrates the dev database once MySQL is healthy", () => {
    const lines = commands("dev-services");
    const up = lines.findIndex((line) => / up .*--wait .* mysql /.test(line));
    const migrate = lines.findIndex((line) => line.includes("node scripts/dev-db-migrate.mjs"));
    assert.notEqual(up, -1);
    assert.ok(migrate > up, lines.join("\n"));
  });
});

describe("make dev-services-recreate", () => {
  it("rewrites the isolation marker after recreating the containers", () => {
    const compose = composeCommands("dev-services-recreate");
    const recreate = compose.findIndex((c) => / up .*--force-recreate /.test(c));
    const marker = compose.findIndex((c) => / run --rm dev-marker$/.test(c));
    assert.notEqual(recreate, -1);
    assert.ok(marker > recreate, `dev-marker must run after the recreate: ${compose.join("\n")}`);
  });
});

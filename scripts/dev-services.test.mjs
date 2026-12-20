// node --test scripts/dev-services.test.mjs
// Dry-runs the dev-services Make targets (`make -n`) and checks the docker compose commands they run.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const ROOT = new URL("..", import.meta.url).pathname;

function composeCommands(target) {
  const result = spawnSync("make", ["-n", "--no-print-directory", target], { cwd: ROOT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split("\n").filter((line) => line.startsWith("docker compose"));
}

describe("make dev-services", () => {
  it("reuses running containers so it never cuts off another worktree's DB tests", () => {
    const [up, marker] = composeCommands("dev-services");
    assert.match(up, / up .*--no-recreate /);
    assert.match(marker, / run --rm dev-marker$/);
  });
});

describe("make dev-services-recreate", () => {
  it("rewrites the isolation marker after recreating the containers", () => {
    const commands = composeCommands("dev-services-recreate");
    const recreate = commands.findIndex((c) => / up .*--force-recreate /.test(c));
    const marker = commands.findIndex((c) => / run --rm dev-marker$/.test(c));
    assert.notEqual(recreate, -1);
    assert.ok(marker > recreate, `dev-marker must run after the recreate: ${commands.join("\n")}`);
  });
});

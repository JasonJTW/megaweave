// node --test scripts/db-test-hook.test.mjs
// What the git hooks (lefthook.yml) run. The pre-commit hook runs the DB tests only for commits that can change their result
// (ADR 0011); `make test`, which CI runs, always includes them.
// CI does not install lefthook here, so this matches the globs of lefthook.yml with node's own matcher.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const LEFTHOOK = readFileSync(new URL("../lefthook.yml", import.meta.url), "utf8");

/** The glob and command of a pre-commit command in lefthook.yml, YAML anchors resolved. */
function hookCommand(name) {
  const block = LEFTHOOK.match(new RegExp(`^    ${name}:\\n((?:      .*\\n)+)`, "m"));
  assert.ok(block, `lefthook.yml has no pre-commit command "${name}"`);
  const field = (key) => block[1].match(new RegExp(`^      ${key}: (.+)$`, "m"))?.[1];
  let glob = field("glob");
  const alias = glob.match(/^\*(\w+)$/);
  if (alias) glob = LEFTHOOK.match(new RegExp(`&${alias[1]} (".+")`))[1];
  return { glob: glob.match(/"(.+)"/)[1], run: field("run") };
}

const runsOn = (name, file) => matchesGlob(file, hookCommand(name).glob);

describe("pre-commit DB tests", () => {
  it("skips them, but not the unit tests, when only client/ changed", () => {
    for (const file of ["client/lib/push.ts", "client/app/[locale]/page.tsx", "client/package.json"]) {
      assert.equal(runsOn("test-db", file), false, file);
      assert.equal(runsOn("test", file), true, file);
    }
  });

  it("runs them when server/ or their setup changed", () => {
    for (const file of [
      "server/src/me.ts",
      "server/db/schema.sql",
      "server/pnpm-lock.yaml",
      "server/jest.db.config.js",
      "docker-compose.dev.yml",
      "scripts/ensure-test-db.sh",
      "scripts/ensure-docker.sh",
      "Makefile",
    ]) {
      assert.equal(runsOn("test-db", file), true, file);
    }
  });

  it("runs the affected unit tests and all DB tests", () => {
    assert.match(hookCommand("test").run, /^node scripts\/server-tests\.mjs \{staged_files\} && pnpm -C client test$/);
    assert.equal(hookCommand("test-db").run, "make test-db");
  });
});

describe("pre-push", () => {
  const section = LEFTHOOK.slice(LEFTHOOK.search(/^pre-push:$/m)).replace(/^\s*#.*\n/gm, "");

  it("keeps the push guards and leaves E2E to CI (ADR 0006)", () => {
    const jobs = [...section.matchAll(/^    - name: (.+)$/gm)].map((match) => match[1]);
    assert.deepEqual(jobs, ["no-push-to-main", "agent-branches-leave-github-alone"]);
    assert.doesNotMatch(section, /e2e|playwright/i);
  });
});

describe("make test", () => {
  it("runs the unit tests and the DB tests", () => {
    const { status, stdout, stderr } = spawnSync("make", ["-n", "--no-print-directory", "test"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(status, 0, stderr);
    assert.match(stdout, /cd server && pnpm test/);
    assert.match(stdout, /cd client && pnpm test/);
    assert.match(stdout, /cd server && pnpm run test:db/);
  });
});

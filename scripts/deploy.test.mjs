// What a deploy must not lose: the production logs, and containers that are only stopped.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("production logs", () => {
  it("the app containers log to the host's journal, which outlives them", () => {
    const compose = read("docker-compose.yml").replace(/^\s*#.*\n/gm, "");
    assert.match(compose, /^x-app-logging: &app-logging\n {2}driver: journald\n/m);
    const journaled = compose
      .split(/^ {2}(?=[a-z][a-z0-9-]*:$)/m)
      .slice(1)
      .filter((block) => /^ {4}logging: \*app-logging$/m.test(block))
      .map((block) => block.slice(0, block.indexOf(":")));
    assert.deepEqual(journaled.sort(), ["backend-api", "backend-worker", "frontend"]);
  });
});

describe("the deploy's low-disk cleanup", () => {
  /** Runs the workflow step with stub commands that only record how they were called. */
  function cleanUp(usedPercent) {
    const step = read(".github/workflows/megaweaving-cicd.yaml").split("- name: Check disk space & Prune Docker\n        run: |\n")[1];
    const script = step.slice(0, step.search(/^ {0,9}\S/m)).replace(/^ {10}/gm, "");
    const dir = mkdtempSync(join(tmpdir(), "deploy-cleanup-"));
    try {
      const log = join(dir, "calls");
      const stub = (name, body) => {
        writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >>"${log}"\n${body}\n`);
        chmodSync(join(dir, name), 0o755);
      };
      stub("df", `echo "Filesystem Size Used Avail Use% Mounted"; echo "/dev/root 29G 1G 1G ${usedPercent}% /"`);
      for (const name of ["docker", "sudo", "journalctl", "apt-get"]) stub(name, "");
      const run = spawnSync("bash", ["-e", "-c", script], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}` } });
      assert.equal(run.status, 0, run.stderr);
      return readFileSync(log, "utf8").split("\n").filter((call) => call && !call.startsWith("df "));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("above 85% removes every unused image, and neither containers, volumes nor the journal", () => {
    const calls = cleanUp(86);
    assert.ok(calls.includes("docker image prune -af"), calls.join("\n"));
    for (const call of calls.filter((c) => c.startsWith("docker "))) assert.match(call, /^docker image prune /);
    assert.doesNotMatch(calls.join("\n"), /journalctl|volume/);
  });

  it("at 85% only removes images older than a day", () => {
    assert.deepEqual(cleanUp(85), ["docker image prune -af --filter until=24h"]);
  });
});

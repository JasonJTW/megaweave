// node --test .agents/skills/contribute/scripts/*.test.mjs
// Runs prepare.sh in a throwaway clone with fake `docker`, `npm`, `make` and `open` on PATH.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PREPARE = new URL("./prepare.sh", import.meta.url).pathname;
const ENSURE_DOCKER = new URL("../../../../scripts/ensure-docker.sh", import.meta.url).pathname;
const SCRIPT = ".agents/skills/contribute/scripts/prepare.sh";

function sandbox({ dockerUp = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "contribute-prepare-"));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  git(root, "init", "--bare", "-q", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", repo);
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  for (const dir of [".agents/skills/contribute/scripts", "scripts", "client", "server/db"]) mkdirSync(join(repo, dir), { recursive: true });
  copyFileSync(PREPARE, join(repo, SCRIPT));
  copyFileSync(ENSURE_DOCKER, join(repo, "scripts/ensure-docker.sh"));
  for (const lock of ["package-lock.json", "client/package-lock.json", "server/package-lock.json"]) writeFileSync(join(repo, lock), "{}\n");
  writeFileSync(join(repo, "server/db/schema.sql"), "CREATE TABLE a (id INT);\n");
  writeFileSync(join(repo, "README.md"), "x\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "-u", "origin", "main");

  const bin = join(root, "bin");
  const calls = join(root, "calls.txt");
  mkdirSync(bin);
  const fake = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  fake("docker", `[ "$1" = info ] && exit ${dockerUp ? 0 : 1}; exit 0`);
  fake("open", "exit 1"); // never launch the real Docker Desktop
  fake("npm", `printf '%s\\n' "npm $*" >> '${calls}'`);
  fake("make", `printf '%s\\n' "make $*" >> '${calls}'`);

  const run = (...args) =>
    spawnSync("bash", [join(repo, SCRIPT), ...args], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: root },
    });
  const called = () => (existsSync(calls) ? readFileSync(calls, "utf8") : "");
  const clearCalls = () => writeFileSync(calls, "");
  /** Commits a change on origin/main from a second clone, leaving `repo` behind. */
  const pushToMain = (path, content) => {
    const other = join(root, `other-${Math.random().toString(36).slice(2)}`);
    git(root, "clone", "-q", origin, other);
    git(other, "config", "user.email", "t@example.com");
    git(other, "config", "user.name", "t");
    writeFileSync(join(other, path), content);
    git(other, "commit", "-qam", `change ${path}`);
    git(other, "push", "-q", "origin", "main");
  };
  return { repo, git: (...a) => git(repo, ...a), run, called, clearCalls, pushToMain };
}

describe("prepare.sh", () => {
  it("detaches onto the latest origin/main and installs dependencies once", () => {
    const s = sandbox();
    s.pushToMain("README.md", "newer\n");
    const r = s.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(s.git("branch", "--show-current").trim(), "");
    assert.equal(s.git("rev-parse", "HEAD"), s.git("rev-parse", "origin/main"));
    assert.match(s.called(), /npm ci --silent\nnpm ci --silent --prefix client\nnpm ci --silent --prefix server\n/);
    assert.match(s.called(), /make e2e-reset/);
    assert.match(r.stdout, /\[prepare\] ready/);

    s.clearCalls();
    assert.equal(s.run().status, 0);
    assert.equal(s.called(), "", "nothing changed, so no npm ci and no reset");
  });

  it("reinstalls when main changes a lockfile and resets E2E when main changes the schema", () => {
    const s = sandbox();
    s.run();
    s.clearCalls();
    s.pushToMain("server/package-lock.json", '{"v":2}\n');
    s.pushToMain("server/db/schema.sql", "CREATE TABLE b (id INT);\n");
    assert.equal(s.run().status, 0);
    assert.match(s.called(), /npm ci/);
    assert.match(s.called(), /make e2e-reset/);
  });

  it("continues with main's copy of itself", () => {
    const s = sandbox();
    s.pushToMain(SCRIPT, readFileSync(PREPARE, "utf8").replace('note "ready"', 'note "ready from main"'));
    const r = s.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /ready from main/);
  });

  it("stashes an interrupted run's work on its agent branch", () => {
    const s = sandbox();
    s.git("switch", "-q", "-c", "agent/ziyi/7-x");
    writeFileSync(join(s.repo, "wip.txt"), "half done\n");
    assert.equal(s.run().status, 0);
    assert.match(s.git("stash", "list"), /contribute-wip agent\/ziyi\/7-x/);
    assert.equal(s.git("status", "--porcelain"), "");
  });

  it("skips (exit 3) and leaves the checkout alone when a human's work is uncommitted", () => {
    const s = sandbox();
    appendFileSync(join(s.repo, "README.md"), "manual edit\n");
    const r = s.run();
    assert.equal(r.status, 3);
    assert.match(r.stdout, /not an agent branch/);
    assert.equal(s.git("branch", "--show-current").trim(), "main");
  });

  it("skips (exit 3) when Docker is not running", () => {
    const s = sandbox({ dockerUp: false });
    const r = s.run();
    assert.equal(r.status, 3);
    assert.match(r.stdout, /Docker is not running/);
  });

  it("--e2e resets only when the checked-out schema differs from the last reset", () => {
    const s = sandbox();
    s.run();
    s.clearCalls();
    assert.equal(s.run("--e2e").status, 0);
    assert.equal(s.called(), "");
    writeFileSync(join(s.repo, "server/db/schema.sql"), "CREATE TABLE c (id INT);\n");
    assert.equal(s.run("--e2e").status, 0);
    assert.match(s.called(), /make e2e-reset/);
  });
});

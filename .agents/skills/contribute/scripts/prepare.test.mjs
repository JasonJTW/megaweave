// node --test .agents/skills/contribute/scripts/*.test.mjs
// Runs prepare.sh in a throwaway clone with fake `docker`, `pnpm`, `make` and `open` on PATH.
import "../../../../scripts/git-test-env.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PREPARE = new URL("./prepare.sh", import.meta.url).pathname;
const WORKTREE = new URL("./worktree.sh", import.meta.url).pathname;
const SETUP_WORKTREE = new URL("../../../../scripts/setup-worktree.sh", import.meta.url).pathname;
const DROP_NPM_MODULES = new URL("../../../../scripts/drop-npm-modules.sh", import.meta.url).pathname;
const ENSURE_DOCKER = new URL("../../../../scripts/ensure-docker.sh", import.meta.url).pathname;
const SCRIPT = ".agents/skills/contribute/scripts/prepare.sh";

function sandbox({ dockerUp = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "contribute prepare-"));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  git(root, "init", "--bare", "-q", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", repo);
  // Like the ECPay skill: a submodule that every checkout initializes (file:// needs allowing).
  writeFileSync(join(root, ".gitconfig"), "[protocol \"file\"]\n\tallow = always\n");
  const sub = join(root, "sub");
  git(root, "init", "-q", "-b", "main", sub);
  writeFileSync(join(sub, "guide.md"), "x\n");
  git(sub, "add", ".");
  git(sub, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "-m", "sub");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  for (const dir of [".agents/skills/contribute/scripts", "scripts", "client", "server/db"]) mkdirSync(join(repo, dir), { recursive: true });
  copyFileSync(PREPARE, join(repo, SCRIPT));
  copyFileSync(ENSURE_DOCKER, join(repo, "scripts/ensure-docker.sh"));
  copyFileSync(WORKTREE, join(repo, ".agents/skills/contribute/scripts/worktree.sh"));
  copyFileSync(SETUP_WORKTREE, join(repo, "scripts/setup-worktree.sh"));
  copyFileSync(DROP_NPM_MODULES, join(repo, "scripts/drop-npm-modules.sh"));
  for (const lock of ["pnpm-lock.yaml", "client/pnpm-lock.yaml", "server/pnpm-lock.yaml"]) writeFileSync(join(repo, lock), "{}\n");
  writeFileSync(join(repo, "server/db/schema.sql"), "CREATE TABLE a (id INT);\n");
  writeFileSync(join(repo, "README.md"), "x\n");
  writeFileSync(join(repo, ".gitignore"), ".env*\nnode_modules\n");
  git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "vendor/sub");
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
  const pnpmDown = join(root, "pnpm-down");
  fake("pnpm", `printf '%s\\n' "pnpm $*" >> '${calls}'; [ ! -e '${pnpmDown}' ]`);
  const failPnpm = (fail) => (fail ? writeFileSync(pnpmDown, "") : rmSync(pnpmDown));
  fake("make", `printf '%s\\n' "make $*" >> '${calls}'`);

  const runScriptIn = (checkout, script, ...args) =>
    spawnSync("bash", [join(checkout, script), ...args], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: root },
    });
  const runScript = (script, ...args) => runScriptIn(repo, script, ...args);
  const run = (...args) => runScript(SCRIPT, ...args);
  const runIn = (checkout) => runScriptIn(checkout, SCRIPT);
  const worktree = (...args) => runScript(".agents/skills/contribute/scripts/worktree.sh", ...args);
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
  return { root, repo, git: (...a) => git(repo, ...a), gitIn: git, run, runIn, worktree, called, clearCalls, failPnpm, pushToMain };
}

describe("prepare.sh", () => {
  it("detaches onto the latest origin/main and installs dependencies once", () => {
    const s = sandbox();
    s.pushToMain("README.md", "newer\n");
    const r = s.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(s.git("branch", "--show-current").trim(), "");
    assert.equal(s.git("rev-parse", "HEAD"), s.git("rev-parse", "origin/main"));
    assert.match(s.called(), /pnpm install --frozen-lockfile --silent\npnpm -C client install --frozen-lockfile --silent\npnpm -C server install --frozen-lockfile --silent\n/);
    assert.match(s.called(), /make e2e-reset/);
    assert.match(r.stdout, /\[prepare\] ready/);

    s.clearCalls();
    assert.equal(s.run().status, 0);
    assert.equal(s.called(), "", "nothing changed, so no pnpm install --frozen-lockfile and no reset");
  });

  it("reinstalls when main changes a lockfile and resets E2E when main changes the schema", () => {
    const s = sandbox();
    s.run();
    s.clearCalls();
    s.pushToMain("server/pnpm-lock.yaml", '{"v":2}\n');
    s.pushToMain("server/db/schema.sql", "CREATE TABLE b (id INT);\n");
    assert.equal(s.run().status, 0);
    assert.match(s.called(), /pnpm install --frozen-lockfile/);
    assert.match(s.called(), /make e2e-reset/);
  });

  it("installs in a linked worktree even after the main checkout did", () => {
    const s = sandbox();
    assert.equal(s.run().status, 0);
    s.git("worktree", "add", "-q", "--detach", join(s.root, "run"), "origin/main");
    s.clearCalls();
    const r = s.runIn(join(s.root, "run"));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(s.called(), /pnpm install --frozen-lockfile/);
  });

  it("replaces node_modules that npm installed, once, and only where it reinstalls", () => {
    const s = sandbox();
    const modules = (dir, marker) => {
      const path = join(s.repo, dir, "node_modules");
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, marker), "{}\n");
      return path;
    };
    const npm = modules("client", ".package-lock.json");
    const pnpm = modules("server", ".modules.yaml");
    const mobile = modules("mobile", ".package-lock.json"); // prepare.sh does not install mobile
    const r = s.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!existsSync(npm));
    assert.ok(existsSync(pnpm));
    assert.ok(existsSync(mobile));
    assert.match(s.called(), /pnpm -C client install --frozen-lockfile/);
  });

  it("retries a failed install on the next run, even back on the lockfiles installed before", () => {
    const s = sandbox();
    assert.equal(s.run().status, 0);
    s.pushToMain("server/pnpm-lock.yaml", '{"v":2}\n');
    s.failPnpm(true);
    assert.notEqual(s.run().status, 0);
    s.pushToMain("server/pnpm-lock.yaml", "{}\n");
    s.failPnpm(false);
    s.clearCalls();
    assert.equal(s.run().status, 0);
    assert.match(s.called(), /pnpm -C server install --frozen-lockfile/);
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

describe("worktree.sh", () => {
  const commitIn = (s, dir, file) => {
    s.gitIn(dir, "config", "user.email", "t@example.com");
    s.gitIn(dir, "config", "user.name", "t");
    writeFileSync(join(dir, file), "work\n");
    s.gitIn(dir, "add", file);
    s.gitIn(dir, "commit", "-qm", `add ${file}`);
  };

  // The sandbox path has a space in it, like a clone under "~/My Projects".
  it("creates a worktree beside the clone off origin/main, then reuses it without reinstalling", () => {
    const s = sandbox();
    s.run();
    writeFileSync(join(s.repo, "server/.env.development"), "SECRET=local\n");
    s.clearCalls();
    const r = s.worktree("agent/ziyi/7-fix-x");
    assert.equal(r.status, 0, r.stderr);
    const path = r.stdout.trim();
    assert.equal(path, join(realpathSync(s.root), "repo-worktrees", "7-fix-x"));
    assert.equal(s.gitIn(path, "branch", "--show-current").trim(), "agent/ziyi/7-fix-x");
    assert.equal(s.gitIn(path, "rev-parse", "HEAD"), s.git("rev-parse", "origin/main"));
    assert.match(s.called(), /pnpm install --frozen-lockfile\npnpm -C client install --frozen-lockfile\npnpm -C server install --frozen-lockfile\n/);
    assert.equal(readFileSync(join(path, "server/.env.development"), "utf8"), "SECRET=local\n");

    writeFileSync(join(path, "wip.txt"), "uncommitted\n");
    s.clearCalls();
    const again = s.worktree("agent/ziyi/7-fix-x");
    assert.equal(again.stdout.trim(), path);
    assert.equal(s.called(), "", "same lockfiles, so no reinstall");
    assert.ok(existsSync(join(path, "wip.txt")), "a cut-off run's work stays");
  });

  it("retries a failed install when the worktree is reused", () => {
    const s = sandbox();
    s.run();
    const branch = "agent/ziyi/11-z";
    const path = s.worktree(branch).stdout.trim();
    writeFileSync(join(path, "server/pnpm-lock.yaml"), '{"v":2}\n');
    s.failPnpm(true);
    assert.notEqual(s.worktree(branch).status, 0);
    s.gitIn(path, "checkout", "-q", "--", ".");
    s.failPnpm(false);
    s.clearCalls();
    assert.equal(s.worktree(branch).status, 0);
    assert.match(s.called(), /pnpm -C server install --frozen-lockfile/);
  });

  it("checks out a branch that was already pushed", () => {
    const s = sandbox();
    s.git("switch", "-q", "-c", "agent/ziyi/8-y");
    commitIn(s, s.repo, "pushed.txt");
    s.git("push", "-q", "origin", "agent/ziyi/8-y");
    s.git("switch", "-q", "--detach", "origin/main");
    s.git("branch", "-q", "-D", "agent/ziyi/8-y");
    const path = s.worktree("agent/ziyi/8-y").stdout.trim();
    assert.ok(existsSync(join(path, "pushed.txt")));
  });

  it("moves an interrupted pre-worktree run's stash into the branch's worktree", () => {
    const s = sandbox();
    s.git("switch", "-q", "-c", "agent/ziyi/9-old");
    writeFileSync(join(s.repo, "half.txt"), "half done\n");
    assert.equal(s.run().status, 0);
    assert.match(s.git("stash", "list"), /contribute-wip agent\/ziyi\/9-old/);

    const r = s.worktree("agent/ziyi/9-old");
    assert.equal(r.status, 0, r.stderr);
    const path = r.stdout.trim();
    assert.equal(readFileSync(join(path, "half.txt"), "utf8"), "half done\n");
    assert.equal(s.git("stash", "list"), "");
  });

  it("leaves a branch from before pnpm uninstalled until main is merged into it", () => {
    const s = sandbox();
    s.git("switch", "-q", "-c", "agent/ziyi/10-npm");
    s.git("rm", "-q", "pnpm-lock.yaml", "client/pnpm-lock.yaml", "server/pnpm-lock.yaml");
    s.git("commit", "-qm", "before pnpm");
    const old = s.git("rev-parse", "HEAD").trim();
    s.git("switch", "-q", "--detach", "origin/main");

    const r = s.worktree("agent/ziyi/10-npm");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /predates pnpm/);
    assert.equal(s.called(), "");

    const path = r.stdout.trim();
    s.gitIn(path, "checkout", "-q", `${old}~1`, "--", ".");
    const again = s.worktree("agent/ziyi/10-npm");
    assert.equal(again.stdout.trim(), path);
    assert.match(s.called(), /pnpm -C server install --frozen-lockfile/);
  });

  it("refuses a branch outside agent/", () => {
    const s = sandbox();
    assert.equal(s.worktree("main").status, 2);
  });

  it("prune removes a merged claim's worktree and keeps unmerged or dirty ones", () => {
    const s = sandbox();
    s.run();
    const merged = s.worktree("agent/ziyi/1-merged").stdout.trim();
    const open = s.worktree("agent/ziyi/2-open").stdout.trim();
    const dirty = s.worktree("agent/ziyi/3-dirty").stdout.trim();
    commitIn(s, merged, "one.txt");
    commitIn(s, open, "two.txt");
    writeFileSync(join(dirty, "three.txt"), "uncommitted\n");
    // The PR merges with a merge commit and GitHub deletes its branch.
    s.gitIn(merged, "push", "-q", "origin", "HEAD:main");
    s.git("fetch", "-q", "origin");

    const r = s.worktree("prune");
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(merged));
    assert.ok(existsSync(open));
    assert.ok(existsSync(dirty));
    assert.equal(s.git("branch", "--list", "agent/ziyi/1-merged"), "");
  });

  it("prune leaves a person's clean worktree alone, even fully on main and never pushed", () => {
    const s = sandbox();
    s.run();
    s.worktree("agent/ziyi/1-x"); // creates the worktrees directory
    const theirs = join(`${s.git("rev-parse", "--show-toplevel").trim()}-worktrees`, "mine");
    s.git("worktree", "add", "-q", "--no-track", "-b", "feat/mine", theirs, "origin/main");
    assert.equal(s.worktree("prune").status, 0);
    assert.ok(existsSync(theirs));
    assert.notEqual(s.git("branch", "--list", "feat/mine"), "");
  });
});

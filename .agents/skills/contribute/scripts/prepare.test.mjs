// node --test .agents/skills/contribute/scripts/*.test.mjs
// Runs prepare.sh in a throwaway clone with fake `docker`, `pnpm`, `make` and `open` on PATH.
import "../../../../scripts/git-test-env.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PREPARE = new URL("./prepare.sh", import.meta.url).pathname;
const WORKTREE = new URL("./worktree.sh", import.meta.url).pathname;
const SETUP_WORKTREE = new URL("../../../../scripts/setup-worktree.sh", import.meta.url).pathname;
const DROP_NPM_MODULES = new URL("../../../../scripts/drop-npm-modules.sh", import.meta.url).pathname;
const ENSURE_DOCKER = new URL("../../../../scripts/ensure-docker.sh", import.meta.url).pathname;
const SETUP = new URL("../SETUP.md", import.meta.url).pathname;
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
  for (const dir of [".agents/skills/contribute/scripts", "scripts", "client", "mobile", "server/db"]) mkdirSync(join(repo, dir), { recursive: true });
  copyFileSync(PREPARE, join(repo, SCRIPT));
  copyFileSync(ENSURE_DOCKER, join(repo, "scripts/ensure-docker.sh"));
  copyFileSync(WORKTREE, join(repo, ".agents/skills/contribute/scripts/worktree.sh"));
  copyFileSync(SETUP_WORKTREE, join(repo, "scripts/setup-worktree.sh"));
  copyFileSync(DROP_NPM_MODULES, join(repo, "scripts/drop-npm-modules.sh"));
  for (const lock of ["pnpm-lock.yaml", "client/pnpm-lock.yaml", "server/pnpm-lock.yaml", "mobile/pnpm-lock.yaml"]) writeFileSync(join(repo, lock), "{}\n");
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
      cwd: checkout,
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
  /** The command the schedule's prompt gives (SETUP.md), typed in a checkout. */
  const launch = () => {
    const [, command] = /First run `([^`]*prepare\.sh[^`]*)`/.exec(readFileSync(SETUP, "utf8"));
    return spawnSync("bash", ["-c", command], { cwd: repo, encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH}`, HOME: root } });
  };
  const clone = join(realpathSync(root), "repo-worktrees", "orchestrator");
  return { root, repo, clone, launch, git: (...a) => git(repo, ...a), gitIn: git, run, runIn, worktree, called, clearCalls, failPnpm, pushToMain };
}

describe("prepare.sh", () => {
  it("creates the orchestrator's worktree on the latest origin/main, installs once, and prints it", () => {
    const s = sandbox();
    s.pushToMain("README.md", "newer\n");
    const r = s.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stdout.trim().split("\n").at(-1), `clone: ${s.clone}`);
    assert.equal(s.gitIn(s.clone, "branch", "--show-current").trim(), "");
    assert.equal(s.gitIn(s.clone, "rev-parse", "HEAD"), s.git("rev-parse", "origin/main"));
    assert.match(s.called(), /pnpm install --frozen-lockfile\npnpm -C client install --frozen-lockfile\npnpm -C server install --frozen-lockfile\n/);
    assert.match(s.called(), /make e2e-reset/);

    s.clearCalls();
    assert.equal(s.run().status, 0);
    assert.equal(s.called(), "", "nothing changed, so no install and no reset");
  });

  it("leaves the checkout it is called from alone: branch, commits and uncommitted work", () => {
    const s = sandbox();
    s.run();
    s.git("switch", "-q", "--detach");
    s.git("commit", "-q", "--allow-empty", "-m", "only on this HEAD");
    appendFileSync(join(s.repo, "README.md"), "manual edit\n");
    const before = [s.git("rev-parse", "HEAD"), s.git("status", "--porcelain")];
    s.pushToMain("server/db/schema.sql", "CREATE TABLE b (id INT);\n");
    assert.equal(s.run().status, 0);
    assert.deepEqual([s.git("rev-parse", "HEAD"), s.git("status", "--porcelain")], before);
    assert.equal(s.git("stash", "list"), "");
    assert.equal(s.gitIn(s.clone, "rev-parse", "HEAD"), s.git("rev-parse", "origin/main"));
  });

  it("the scheduled prompt's command runs main's copy, not an older one on the checkout's branch", () => {
    const s = sandbox();
    s.git("switch", "-q", "-c", "feat/older");
    writeFileSync(join(s.repo, SCRIPT), "git switch --quiet --detach origin/main; exit 9\n");
    s.git("commit", "-qam", "an older prepare.sh");
    const r = s.launch();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stdout.trim().split("\n").at(-1), `clone: ${s.clone}`);
    assert.equal(s.git("branch", "--show-current").trim(), "feat/older");
  });

  it("keeps the checkout's FETCH_HEAD, which a person may be about to merge", () => {
    const s = sandbox();
    s.git("push", "-q", "origin", "main:topic");
    s.git("fetch", "-q", "origin", "topic");
    const fetchHead = () => readFileSync(join(s.repo, ".git/FETCH_HEAD"), "utf8");
    const before = fetchHead();
    s.pushToMain("README.md", "newer\n");
    const r = s.launch();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fetchHead(), before);
    assert.equal(s.gitIn(s.clone, "show", "HEAD:README.md"), "newer\n");
  });

  it("updates and prunes only main's and agent branches' tracking refs", () => {
    const s = sandbox();
    s.git("push", "-q", "origin", "main:feat/shared", "main:feat/gone", "main:agent/ziyi/20-live", "main:agent/ziyi/21-gone");
    s.git("fetch", "-q", "origin");
    const ref = (name) => s.git("for-each-ref", "--format=%(objectname)", `refs/remotes/origin/${name}`).trim();
    const old = ref("feat/shared");
    s.pushToMain("README.md", "newer\n");
    s.gitIn(join(s.root, "origin.git"), "branch", "-f", "feat/shared", "main");
    s.gitIn(join(s.root, "origin.git"), "branch", "-f", "agent/ziyi/20-live", "main");
    s.gitIn(join(s.root, "origin.git"), "branch", "-D", "feat/gone", "agent/ziyi/21-gone");
    assert.equal(s.launch().status, 0);
    assert.equal(ref("feat/shared"), old);
    assert.equal(ref("feat/gone"), old);
    assert.notEqual(ref("main"), old);
    assert.equal(ref("agent/ziyi/20-live"), ref("main"));
    assert.equal(ref("agent/ziyi/21-gone"), "");
  });

  it("uses the fetched main even when a local tag is named origin/main", () => {
    const s = sandbox();
    s.git("tag", "origin/main");
    s.pushToMain(SCRIPT, `${readFileSync(PREPARE, "utf8")}echo "newer script"\n`);
    for (const again of [false, true]) {
      const r = s.launch();
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /newer script/, again ? "updates the worktree" : "creates the worktree");
      assert.equal(s.gitIn(s.clone, "rev-parse", "HEAD"), s.git("rev-parse", "refs/remotes/origin/main"));
      if (!again) s.pushToMain("README.md", "newer\n");
    }
    const w = s.worktree("agent/t/1-x");
    assert.equal(w.status, 0, w.stdout + w.stderr);
    assert.equal(s.git("rev-parse", "agent/t/1-x"), s.git("rev-parse", "refs/remotes/origin/main"));
  });

  it("the scheduled prompt's command fails when main's copy cannot be read", () => {
    const s = sandbox();
    s.git("rm", "-q", SCRIPT);
    s.git("commit", "-qm", "gone");
    s.git("push", "-q", "origin", "main");
    assert.notEqual(s.launch().status, 0);
  });

  it("gives the same worktree when run from the orchestrator's own or a claim's", () => {
    const s = sandbox();
    s.run();
    const claim = s.worktree("agent/ziyi/7-x").stdout.trim();
    s.gitIn(claim, "commit", "-q", "--allow-empty", "-m", "work");
    for (const from of [s.clone, claim]) {
      const r = s.runIn(from);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.stdout.trim().split("\n").at(-1), `clone: ${s.clone}`);
    }
    assert.equal(s.gitIn(claim, "branch", "--show-current").trim(), "agent/ziyi/7-x");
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

  it("reinstalls when only mobile's lockfile changes", () => {
    const s = sandbox();
    s.run();
    s.clearCalls();
    s.pushToMain("mobile/pnpm-lock.yaml", '{"v":2}\n');
    assert.equal(s.run().status, 0);
    assert.match(s.called(), /pnpm -C mobile install --frozen-lockfile/);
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

  it("keeps stray edits of the orchestrator's worktree in the stash", () => {
    const s = sandbox();
    s.run();
    writeFileSync(join(s.clone, "wip.txt"), "x\n");
    assert.equal(s.run().status, 0);
    assert.match(s.git("stash", "list"), /contribute-orchestrator/);
    assert.equal(s.gitIn(s.clone, "status", "--porcelain"), "");
  });

  it("skips (exit 3) when the orchestrator's worktree has commits main lacks, touching nothing", () => {
    const s = sandbox();
    s.run();
    s.gitIn(s.clone, "commit", "-q", "--allow-empty", "-m", "stray");
    writeFileSync(join(s.clone, "wip.txt"), "x\n");
    const before = [s.gitIn(s.clone, "rev-parse", "HEAD"), s.git("branch", "--list")];
    s.pushToMain("README.md", "newer\n");
    const r = s.run();
    assert.equal(r.status, 3);
    assert.match(r.stdout, new RegExp(`not on main \\(${s.gitIn(s.clone, "rev-parse", "--short", "HEAD").trim()}\\)`));
    assert.deepEqual([s.gitIn(s.clone, "rev-parse", "HEAD"), s.git("branch", "--list")], before);
    assert.equal(s.git("stash", "list"), "");
    assert.ok(existsSync(join(s.clone, "wip.txt")));
  });

  it("skips (exit 3) when a person put the orchestrator's worktree on a branch", () => {
    const s = sandbox();
    s.run();
    s.gitIn(s.clone, "switch", "-q", "-c", "feat/mine");
    const r = s.run();
    assert.equal(r.status, 3);
    assert.match(r.stdout, /is on a branch/);
    assert.equal(s.gitIn(s.clone, "branch", "--show-current").trim(), "feat/mine");
  });

  it("skips (exit 3) when another repository sits at the orchestrator's path, touching nothing in it", () => {
    const s = sandbox();
    s.gitIn(s.root, "clone", "-q", join(s.root, "origin.git"), s.clone);
    s.gitIn(s.clone, "switch", "-q", "--detach");
    writeFileSync(join(s.clone, "theirs.txt"), "x\n");
    const r = s.run();
    assert.equal(r.status, 3);
    assert.match(r.stdout, /is another repository/);
    assert.match(s.gitIn(s.clone, "status", "--porcelain"), /theirs\.txt/);
  });

  it("skips (exit 3) when the orchestrator's path is a link to a person's checkout, touching nothing", () => {
    const s = sandbox();
    s.git("switch", "-q", "--detach");
    appendFileSync(join(s.repo, "README.md"), "unfinished\n");
    mkdirSync(join(s.root, "repo-worktrees"));
    symlinkSync(s.repo, s.clone);
    s.pushToMain("client/pnpm-lock.yaml", '{"v":2}\n');
    const head = s.git("rev-parse", "HEAD");
    const r = s.run();
    assert.equal(r.status, 3);
    assert.match(r.stdout, /leads to another checkout/);
    assert.equal(s.git("rev-parse", "HEAD"), head);
    assert.match(s.git("status", "--porcelain"), /README\.md/);
  });

  it("creates the worktree again after its folder was deleted", () => {
    const s = sandbox();
    s.run();
    rmSync(s.clone, { recursive: true });
    assert.equal(s.run().status, 0);
    assert.ok(existsSync(join(s.clone, "README.md")));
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
    // As prepare.sh did when runs worked in the clone itself.
    s.git("stash", "push", "-q", "--include-untracked", "-m", "contribute-wip agent/ziyi/9-old");
    s.git("switch", "-q", "--detach", "origin/main");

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

  it("prune keeps a claim's unpushed commits when a merged tag has the branch's name", () => {
    const s = sandbox();
    const path = s.worktree("agent/ziyi/15-tag").stdout.trim();
    s.git("tag", "agent/ziyi/15-tag", "main");
    s.gitIn(path, "commit", "-q", "--allow-empty", "-m", "unpushed work");
    const r = s.worktree("prune");
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(path));
    assert.equal(s.git("log", "-1", "--format=%s", "refs/heads/agent/ziyi/15-tag").trim(), "unpushed work");
  });

  it("creates a claim's worktree again after its folder was deleted, and prunes it once merged", () => {
    const s = sandbox();
    const path = s.worktree("agent/ziyi/16-gone").stdout.trim();
    s.gitIn(path, "commit", "-q", "--allow-empty", "-m", "unpushed work");
    rmSync(path, { recursive: true });
    assert.equal(s.worktree("prune").status, 0);
    const again = s.worktree("agent/ziyi/16-gone");
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout.trim(), path);
    assert.equal(s.gitIn(path, "log", "-1", "--format=%s").trim(), "unpushed work");

    s.gitIn(path, "push", "-q", "origin", "HEAD:main");
    s.git("fetch", "-q", "origin");
    rmSync(path, { recursive: true });
    assert.equal(s.worktree("prune").status, 0);
    assert.equal(s.git("branch", "--list", "agent/ziyi/16-gone"), "");
    assert.doesNotMatch(s.git("worktree", "list"), /16-gone/);
  });

  it("keeps a person's worktree whose disk is not mounted, with its staged work", () => {
    const s = sandbox();
    const theirs = join(s.root, "usb");
    s.git("worktree", "add", "-q", "--detach", theirs, "main");
    writeFileSync(join(theirs, "staged.txt"), "x\n");
    s.gitIn(theirs, "add", "staged.txt");
    renameSync(theirs, `${theirs}-unmounted`);
    assert.equal(s.run().status, 0);
    assert.equal(s.worktree("prune").status, 0);
    renameSync(`${theirs}-unmounted`, theirs);
    assert.match(s.gitIn(theirs, "status", "--porcelain"), /A  staged\.txt/);
  });

  it("refuses a branch a person is rebasing, though their checkout shows as detached", () => {
    const s = sandbox();
    s.git("switch", "-q", "-c", "agent/ziyi/17-rebase");
    writeFileSync(join(s.repo, "README.md"), "mine\n");
    s.git("commit", "-qam", "mine");
    s.pushToMain("README.md", "theirs\n");
    s.git("fetch", "-q", "origin");
    assert.throws(() => s.git("rebase", "origin/main"));
    const r = s.worktree("agent/ziyi/17-rebase");
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, "");
    assert.equal(existsSync(join(s.root, "repo-worktrees", "17-rebase")), false);
  });

  it("prune keeps new files that the person's git config hides from status", () => {
    const s = sandbox();
    s.git("config", "status.showUntrackedFiles", "no");
    const path = s.worktree("agent/ziyi/19-new").stdout.trim();
    writeFileSync(join(path, "new.ts"), "x\n");
    assert.equal(s.worktree("prune").status, 0);
    assert.ok(existsSync(join(path, "new.ts")));
  });

  it("refuses a claim's path that a person replaced with another checkout", () => {
    const s = sandbox();
    const branch = "agent/ziyi/18-moved";
    const path = s.worktree(branch).stdout.trim();
    const theirs = join(s.root, "theirs");
    renameSync(path, join(s.root, "moved"));
    s.gitIn(s.root, "clone", "-q", "origin.git", theirs);
    s.gitIn(theirs, "switch", "-q", "-c", branch);
    const refused = (what) => {
      const r = s.worktree(branch);
      assert.equal(r.status, 2, what);
      assert.equal(r.stdout, "");
      assert.equal(s.worktree("prune").status, 0);
      assert.ok(existsSync(join(path, "README.md")), `${what}: prune leaves it`);
    };
    symlinkSync(theirs, path);
    refused("a link");
    rmSync(path);
    renameSync(theirs, path);
    refused("another clone");
  });

  it("refuses a worktrees folder that is a link, so no checkout behind it is touched", () => {
    const s = sandbox();
    symlinkSync(s.root, join(s.root, "repo-worktrees"));
    const theirs = join(realpathSync(s.root), "12-mine");
    s.git("worktree", "add", "-q", "-b", "agent/ziyi/12-mine", theirs, "main");
    for (const arg of ["agent/ziyi/12-mine", "agent/ziyi/13-new", "prune"]) {
      const r = s.worktree(arg);
      assert.equal(r.status, 2, arg);
      assert.match(r.stderr, /is a link/);
    }
    const run = s.run();
    assert.equal(run.status, 3);
    assert.match(run.stdout, /is a link/);
    assert.ok(existsSync(join(theirs, "README.md")));
    assert.equal(existsSync(join(s.root, "orchestrator")), false);
  });

  it("refuses a branch checked out in a person's checkout, leaving their edits alone", () => {
    const s = sandbox();
    s.git("switch", "-q", "-c", "agent/ziyi/12-mine");
    appendFileSync(join(s.repo, "README.md"), "unfinished\n");
    const r = s.worktree("agent/ziyi/12-mine");
    assert.equal(r.status, 2);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /is checked out in/);
    assert.match(s.git("status", "--porcelain"), /README\.md/);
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

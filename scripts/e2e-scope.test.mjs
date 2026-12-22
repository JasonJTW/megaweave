// node --test scripts/
import "./git-test-env.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ciDecision, e2eDecision, touchesE2E } from "./e2e-scope.mjs";

describe("touchesE2E", () => {
  it("ignores docs, workflows, the mobile app, agent files and the repo's own scripts", () => {
    assert.deepEqual(
      touchesE2E([
        "README.md",
        "client/README.md",
        "docs/adr/0006-prs-verified-on-latest-main.md",
        ".github/workflows/ci.yml",
        ".agents/skills/contribute/scripts/agent.mjs",
        "lefthook.yml",
        "mobile/src/app/sign-in.tsx",
        "mobile/package-lock.json",
        "scripts/review-pool.mjs",
        "scripts/main-ruleset.json",
      ]),
      [],
    );
  });

  it("keeps app code and the scripts the E2E stack runs", () => {
    const app = [
      "client/app/page.tsx",
      "server/src/server.ts",
      "server/db/schema.sql",
      "docker-compose.e2e.yml",
      "Makefile",
      "scripts/e2e-lock.sh",
      "scripts/ensure-docker.sh",
    ];
    assert.deepEqual(touchesE2E(app), app);
  });

  it("keeps the E2E workflow and this script, so changing them runs E2E", () => {
    const own = [".github/workflows/e2e.yml", "scripts/e2e-scope.mjs"];
    assert.deepEqual(touchesE2E(own), own);
  });
});

describe("e2eDecision", () => {
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = (cwd, file) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), `${Math.random()}\n`);
    git(cwd, "add", file);
    git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", file);
    return git(cwd, "rev-parse", "HEAD");
  };
  const repo = () => {
    const cwd = mkdtempSync(join(tmpdir(), "e2e-scope-"));
    git(cwd, "init", "-q", "-b", "main");
    commit(cwd, "client/app/page.tsx");
    git(cwd, "checkout", "-qb", "feature");
    return cwd;
  };
  const push = (sha) => `refs/heads/feature ${sha} refs/heads/feature ${"0".repeat(40)}\n`;

  it("skips a branch that only changes docs and workflows", () => {
    const cwd = repo();
    commit(cwd, "docs/notes.md");
    const sha = commit(cwd, ".github/workflows/ci.yml");
    assert.match(e2eDecision(push(sha), { base: "main", cwd, env: {} }), /^skip: /);
  });

  it("runs when any commit on the branch changes app code, even if the last one is docs", () => {
    const cwd = repo();
    commit(cwd, "server/src/server.ts");
    const sha = commit(cwd, "docs/notes.md");
    assert.equal(e2eDecision(push(sha), { base: "main", cwd, env: {} }), "run");
  });

  it("runs when E2E_FORCE=1", () => {
    const cwd = repo();
    const sha = commit(cwd, "docs/notes.md");
    assert.equal(e2eDecision(push(sha), { base: "main", cwd, env: { E2E_FORCE: "1" } }), "run");
  });

  it("skips a push that only deletes a branch", () => {
    assert.match(e2eDecision(`(delete) ${"0".repeat(40)} refs/heads/feature abc\n`, { env: {} }), /^skip: /);
  });

  it("throws when the diff cannot be read, so the CLI runs E2E", () => {
    const cwd = repo();
    const sha = commit(cwd, "docs/notes.md");
    assert.throws(() => e2eDecision(push(sha), { base: "no-such-ref", cwd, env: {} }));
  });

  describe("ciDecision", () => {
    // The pull_request checkout: a merge commit of the PR branch into main
    const prMerge = (prFile, mainFile) => {
      const cwd = repo();
      commit(cwd, prFile);
      git(cwd, "checkout", "-q", "main");
      if (mainFile) commit(cwd, mainFile);
      git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-ff", "-m", "merge", "feature");
      return cwd;
    };

    it("skips a docs-only PR even when main moved app code since it branched", () => {
      const cwd = prMerge("docs/notes.md", "server/src/server.ts");
      assert.match(ciDecision({ cwd, env: {} }), /^skip: /);
    });

    it("runs a PR that changes app code", () => {
      const cwd = prMerge("client/app/page.tsx");
      assert.equal(ciDecision({ cwd, env: {} }), "run");
    });

    it("throws without the merge commit's parent, so the CLI runs E2E", () => {
      const cwd = mkdtempSync(join(tmpdir(), "e2e-scope-"));
      git(cwd, "init", "-q");
      commit(cwd, "docs/notes.md");
      assert.throws(() => ciDecision({ cwd, env: {} }));
    });
  });
});

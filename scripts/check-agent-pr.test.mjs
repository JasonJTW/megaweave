// node --test scripts/
import "./git-test-env.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bodyModels,
  checkAgentPr,
  forbiddenChanges,
  isAgentBranch,
  parseAllowlist,
  prePushErrors,
  trailerModels,
} from "./check-agent-pr.mjs";

const allowlist = { models: ["claude-opus-5-5", "gpt-6.3-astra"], previous: ["gpt-6.1-sol"] };
const commit = (message, parents = 1, sha = "a".repeat(40)) => ({ sha, message, parents });
const signed = (model) =>
  `fix(weave): fail on zero deductible items\n\nBody text.\n\nModel: ${model}\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;
const body = (model) => `Closes #121\n\n## Summary\n\nStuff.\n\nModel: ${model}\n`;

describe("isAgentBranch", () => {
  it("matches agent/ branches only", () => {
    assert.equal(isAgentBranch("agent/cyrus/121-zero-items"), true);
    assert.equal(isAgentBranch("t3/contribute-skill"), false);
    assert.equal(isAgentBranch("feature/agent/x"), false);
    assert.equal(isAgentBranch(undefined), false);
  });
});

describe("parseAllowlist", () => {
  const model = (id) => ({ id, effort: "high" });
  const codex = (id, minCli = "0.177.0") => ({ ...model(id), minCli });

  it("reads one Claude and one Codex model from the committed file", () => {
    const text = readFileSync("scripts/agent-models.json", "utf8");
    assert.deepEqual(Object.keys(JSON.parse(text).models).sort(), ["claude", "codex"]);
    const { models, previous } = parseAllowlist(text);
    assert.equal(models.length, 2);
    assert.ok(!previous.some((id) => models.includes(id)));
  });

  it("returns the ids, with no previous models by default", () => {
    assert.deepEqual(parseAllowlist(JSON.stringify({ models: { claude: model("a"), codex: codex("b") } })), {
      models: ["a", "b"],
      previous: [],
    });
  });

  it("rejects a malformed file", () => {
    for (const bad of [
      {},
      { models: ["a", "b"] },
      { models: { claude: model("a") } },
      { models: { claude: model("a"), codex: codex("") } },
      { models: { claude: model("a"), codex: { id: "b", minCli: "0.177.0" } } },
      { models: { claude: model("a"), codex: model("b") } },
      { models: { claude: model("a"), codex: codex("b", 0.177) } },
      { models: { claude: model("a"), codex: codex("b", "latest") } },
      { models: { claude: model("a"), codex: codex("b") }, previous: "c" },
    ]) {
      assert.throws(() => parseAllowlist(JSON.stringify(bad)), /must be/);
    }
  });
});

describe("bodyModels", () => {
  it("finds Model lines, tolerating surrounding spaces", () => {
    assert.deepEqual(bodyModels(body("gpt-6.3-astra")), ["gpt-6.3-astra"]);
    assert.deepEqual(bodyModels("  Model:   claude-opus-5-5  \r\nother"), ["claude-opus-5-5"]);
  });

  it("ignores lines that only mention a model", () => {
    assert.deepEqual(bodyModels("The Model: field is below\n**Model:** x"), []);
    assert.deepEqual(bodyModels(null), []);
  });
});

describe("trailerModels", () => {
  it("reads the trailer block only", () => {
    assert.deepEqual(trailerModels(signed("claude-opus-5-5")), ["claude-opus-5-5"]);
    assert.deepEqual(trailerModels("subject\n\nModel: gpt-6.3-astra\n\nCo-Authored-By: x <y@z>"), []);
    assert.deepEqual(trailerModels("Model: gpt-6.3-astra"), []);
  });
});

describe("checkAgentPr", () => {
  it("passes non-agent branches without looking", () => {
    assert.deepEqual(checkAgentPr({ headRef: "t3/x", body: "", commits: [commit("x")], allowlist }), []);
  });

  it("passes a declared, allowed model on body and commits, skipping merge commits", () => {
    const errors = checkAgentPr({
      headRef: "agent/ziyi/121-zero-items",
      body: body("claude-opus-5-5"),
      commits: [commit(signed("claude-opus-5-5")), commit("Merge branch 'main' into agent/ziyi/121", 2)],
      allowlist,
    });
    assert.deepEqual(errors, []);
  });

  it("fails without a Model line, or with two", () => {
    const missing = checkAgentPr({ headRef: "agent/a/1-x", body: "Closes #1", commits: [], allowlist });
    assert.equal(missing.length, 1);
    assert.match(missing[0], /exactly one line/);
    const twice = checkAgentPr({
      headRef: "agent/a/1-x",
      body: `${body("gpt-6.3-astra")}\nModel: claude-opus-5-5`,
      commits: [],
      allowlist,
    });
    assert.match(twice[0], /found 2/);
  });

  it("fails a model outside the allowlist", () => {
    const errors = checkAgentPr({
      headRef: "agent/a/1-x",
      body: body("claude-sonnet-5"),
      commits: [commit(signed("claude-sonnet-5"))],
      allowlist,
    });
    assert.match(errors[0], /not an allowed model/);
  });

  it("lets a PR begun on a previous model be finished on a current one", () => {
    const commits = [commit(signed("gpt-6.1-sol")), commit(signed("gpt-6.3-astra"))];
    const check = (model) => checkAgentPr({ headRef: "agent/a/1-x", body: body(model), commits, allowlist });
    assert.deepEqual(check("gpt-6.3-astra"), []);
    assert.match(check("gpt-6.1-sol")[0], /not an allowed model/);
  });

  it("lets either current model finish a PR begun on the other", () => {
    const commits = [commit(signed("gpt-6.3-astra")), commit(signed("claude-opus-5-5"))];
    for (const model of allowlist.models) {
      assert.deepEqual(checkAgentPr({ headRef: "agent/a/1-x", body: body(model), commits, allowlist }), []);
    }
  });

  it("fails a commit whose trailer is missing or names a model outside the allowlist", () => {
    const errors = checkAgentPr({
      headRef: "agent/a/1-x",
      body: body("gpt-6.3-astra"),
      commits: [
        commit(signed("gpt-6.3-astra"), 1, "1".repeat(40)),
        commit("feat: no trailer", 1, "2".repeat(40)),
        commit(signed("claude-sonnet-5"), 1, "3".repeat(40)),
      ],
      allowlist,
    });
    assert.equal(errors.length, 2);
    assert.match(errors[0], /^Commit 222222222222 \("feat: no trailer"\).*found: none/);
    assert.match(errors[1], /^Commit 333333333333 .*found: claude-sonnet-5/);
  });
});

describe("agent branches leave .github/ alone", () => {
  it("flags any path under .github/ and nothing else", () => {
    assert.deepEqual(forbiddenChanges(["server/src/a.ts", "docs/github.md", "x/.github/y"]), []);
    const [error] = forbiddenChanges(["server/src/a.ts", ".github/workflows/evil.yml"]);
    assert.match(error, /\.github\/workflows\/evil\.yml/);
  });

  it("fails an agent PR that changes a workflow, even with a valid model", () => {
    const errors = checkAgentPr({
      headRef: "agent/ziyi/121-zero-items",
      body: body("claude-opus-5-5"),
      commits: [commit(signed("claude-opus-5-5"))],
      allowlist,
      files: ["server/src/a.ts", ".github/workflows/ci.yml"],
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /never change \.github\//);
  });

  it("lets other branches change .github/", () => {
    assert.deepEqual(
      checkAgentPr({ headRef: "ci/deploy", body: "", commits: [], allowlist, files: [".github/workflows/ci.yml"] }),
      [],
    );
  });

  it("pre-push stops an agent/ branch whose own commits change .github/, ignoring main's", () => {
    const repo = mkdtempSync(join(tmpdir(), "agent-pre-push-"));
    const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    const commitFile = (path, message) => {
      mkdirSync(join(repo, path, ".."), { recursive: true });
      writeFileSync(join(repo, path), `${message}\n`);
      git("add", ".");
      git("commit", "-qm", message);
      return git("rev-parse", "HEAD");
    };
    commitFile("README.md", "init");
    git("switch", "-qc", "agent/ziyi/1-x");
    const clean = commitFile("server/a.ts", "work");
    git("switch", "-q", "main");
    commitFile(".github/workflows/ci.yml", "main changes a workflow");
    git("switch", "-q", "agent/ziyi/1-x");
    git("merge", "-q", "--no-edit", "main");
    const merged = git("rev-parse", "HEAD");
    const dirty = commitFile(".github/workflows/evil.yml", "agent adds a workflow");
    const zero = "0".repeat(40);
    const push = (sha, ref = "refs/heads/agent/ziyi/1-x") => `refs/heads/x ${sha} ${ref} ${zero}\n`;

    assert.deepEqual(prePushErrors(push(clean), { base: "main", cwd: repo }), []);
    assert.deepEqual(prePushErrors(push(merged), { base: "main", cwd: repo }), []);
    assert.equal(prePushErrors(push(dirty), { base: "main", cwd: repo }).length, 1);
    assert.deepEqual(prePushErrors(push(dirty, "refs/heads/ci/x"), { base: "main", cwd: repo }), []);
    assert.deepEqual(prePushErrors(`(delete) ${zero} refs/heads/agent/ziyi/1-x ${dirty}\n`, { base: "main", cwd: repo }), []);
  });
});

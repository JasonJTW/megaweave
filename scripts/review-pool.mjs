#!/usr/bin/env node
// Review token pool and verdict cache (ADR 0008, ADR 0006 amendment), run by
// .github/workflows/claude-code-review.yml, claude-security-review.yml, codex-review.yml
// and .github/actions/claude-review. Pure logic is exported and covered by
// scripts/review-pool.test.mjs; the CLI reads env and writes $GITHUB_OUTPUT.
//
//   node scripts/review-pool.mjs plan     KIND, PR_NUMBER, BASE_SHA, HEAD_SHA, PROMPT_VERSION,
//                                         HAS_MAINTAINER_TOKEN, HAS_ZIYI_TOKEN, [WORKFLOW_FILE],
//                                         [DIFF_FILE], [HAS_CODEX_CYRUS, HAS_CODEX_ZIYI]
//        -> relevant, cache_key, primary, fallback, workflow_changed,
//           codex_primary, codex_fallback (KIND=codex)
//   node scripts/review-pool.mjs retry    OUTCOME, VERDICT, FALLBACK -> retry
//   node scripts/review-pool.mjs result   PRIMARY, FALLBACK, PRIMARY_VERDICT, FALLBACK_VERDICT,
//                                         FALLBACK_RAN, LABEL -> verdict, token
//   node scripts/review-pool.mjs scrub    VERDICT_FILE, AUTH_FILE, [SEED_AUTH_JSON] -> verdict (base64)
//   node scripts/review-pool.mjs codex-mode  RELEVANT, CACHE_HIT, CODEX_PRIMARY, CODEX_VERDICT,
//                                         RETRY_VERDICT (base64), [CODEX_FALLBACK, CODEX_RESULT,
//                                         RETRY_RESULT] -> mode, verdict (JSON)
//   node scripts/review-pool.mjs codex-comment  VERDICT (JSON), HEAD_SHA, CURRENT_HEAD_SHA, OUT_FILE
//                                         -> post (body written to OUT_FILE when true)
//   node scripts/review-pool.mjs enforce  LABEL, VERDICT, CACHE_HIT, [VERDICT_DIR, COMMENT_POSTED,
//                                         DEFER_TO_CODEX] -> cacheable
//   node scripts/review-pool.mjs auth-writeback  AUTH_FILE, SEED_AUTH_JSON, OUT_FILE -> write
//   node scripts/review-pool.mjs accepted-limits  PR_NUMBER, GITHUB_REPOSITORY, OUT_FILE
//                                         (the maintainer's Accepted limits, for the reviewers)
//   node scripts/review-pool.mjs rounds <pr>  -> JSON {pr, rounds, limit, stop} on stdout; run by
//                                         the agent that follows the PR, not by CI
//
// Tokens and Codex accounts are only ever named here (Claude "maintainer", "ziyi"; Codex
// "cyrus", "ziyi"); their values stay in the workflows' `with:` inputs.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Bump a workflow's PROMPT_VERSION when its prompt changes, so cached verdicts expire.
// .agents/ and .claude/ hold skills and settings that contributors' agents run unattended
// with push access (the contribute skill's scripts, hooks), so both reviews cover them.
// A PR that matches none of these passes the reviews unread, so a new top-level directory goes
// here or in the unreviewed list of review-pool.test.mjs, which fails until it is in one.
const CODE_PATHS = /^(client|server|mobile|services|\.github|scripts|\.agents|\.claude)\//;
// mobile/: the session token, requests, sign-in and link handling, and the app's native config
const SECURITY_PATHS =
  /^(server\/src\/|client\/app\/api\/|client\/middleware\.ts$|client\/next\.config\.ts$|mobile\/src\/lib\/|mobile\/src\/app\/sign-in\.tsx$|mobile\/app\.(json|config\.ts)$|\.github\/|scripts\/|\.agents\/|\.claude\/)/;

// code-review.md applies the AGENTS.md sections by reference, so AGENTS.md is part of its standard.
export const KINDS = {
  code: { standards: ["docs/agents/code-review.md", "AGENTS.md"] },
  security: { standards: ["docs/agents/security-review.md"] },
  codex: {
    standards: ["docs/agents/code-review.md", "docs/agents/security-review.md", "AGENTS.md"],
  },
};

export const TOKENS = ["maintainer", "ziyi"];

// The ChatGPT accounts behind Codex Review. Each has its own auth.json secret and its own
// concurrency group in codex-review.yml (cyrus: CODEX_AUTH_JSON, ziyi: CODEX_AUTH_JSON_ZIYI).
export const CODEX_ACCOUNTS = ["cyrus", "ziyi"];

/** Odd PRs take the first name of `pair` first, even PRs the second; unset names drop out. */
function pickPair(prNumber, pair, available) {
  const pr = Number(prNumber);
  if (!Number.isInteger(pr) || pr <= 0) throw new Error(`Invalid PR number: ${prNumber}`);
  const order = pr % 2 === 1 ? pair : [...pair].reverse();
  const usable = order.filter((name) => available[name]);
  return { primary: usable[0] ?? "", fallback: usable[1] ?? "", preferred: order[0] };
}

function assertKind(kind) {
  if (!Object.hasOwn(KINDS, kind)) throw new Error(`Unknown review kind: ${kind}`);
}

/** Whether a PR touching `files` needs this review. */
export function isRelevant(kind, files) {
  assertKind(kind);
  const code = files.some((f) => CODE_PATHS.test(f));
  const security = files.some((f) => SECURITY_PATHS.test(f));
  if (kind === "code") return code;
  if (kind === "security") return security;
  return code || security;
}

/**
 * Primary and fallback token names. Odd PRs start on the maintainer token for code
 * review, even PRs on ziyi; security review uses the opposite order, so one PR's two
 * reviews draw on both subscriptions. The Codex stand-in follows code review's order.
 * Unset tokens are dropped; '' means none.
 */
export function pickTokens(prNumber, kind, available) {
  assertKind(kind);
  const pair = kind === "security" ? [...TOKENS].reverse() : TOKENS;
  return pickPair(prNumber, pair, available);
}

/**
 * Primary and fallback Codex accounts: odd PRs start on cyrus, even PRs on ziyi, so the
 * Codex reviews draw on both ChatGPT subscriptions. Unset accounts are dropped; '' means none.
 */
export function pickCodexAccounts(prNumber, available) {
  return pickPair(prNumber, CODEX_ACCOUNTS, available);
}

/** `{ blocking, summary }` from a review's structured output, or null when it is not a verdict. */
export function parseVerdict(text) {
  if (typeof text !== "string" || text.trim() === "") return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object") return null;
  if (typeof value.blocking !== "boolean" || typeof value.summary !== "string") return null;
  const verdict = { blocking: value.blocking, summary: value.summary };
  if (typeof value.comment === "string") verdict.comment = value.comment;
  return verdict;
}

/**
 * Retry with the fallback token when the primary run failed or returned no verdict.
 * A blocking verdict is a verdict, so it never retries.
 */
export function needsRetry({ outcome, verdict, fallback }) {
  if (!fallback) return false;
  return outcome !== "success" || parseVerdict(verdict) === null;
}

/**
 * Cache key over what a review's verdict depends on: the PR's own diff against its
 * merge-base, the review standard files and the prompt version. Never the head SHA:
 * merging main into the PR makes a new commit, and the key must survive it (ADR 0006).
 */
export function cacheKey({ kind, promptVersion, standards, diff }) {
  assertKind(kind);
  const hash = createHash("sha256");
  const part = (value) => {
    const buf = Buffer.from(String(value), "utf8");
    hash.update(`${buf.length}:`);
    hash.update(buf);
  };
  part(kind);
  part(promptVersion);
  for (const { path, content } of standards) {
    part(path);
    part(content);
  }
  part(diff);
  return `review-verdict-${kind}-${hash.digest("hex")}`;
}

/** Secret strings from an auth.json (token-like values), for scrubbing model output. */
export function secretValues(authJson) {
  const found = [];
  const walk = (value) => {
    if (typeof value === "string") {
      if (value.length >= 16) found.push(value);
    } else if (value && typeof value === "object") {
      for (const v of Object.values(value)) walk(v);
    }
  };
  walk(JSON.parse(authJson));
  return found;
}

export function containsSecret(text, secrets) {
  return secrets.some((secret) => text.includes(secret));
}

/**
 * The Codex verdict crosses jobs as base64. GitHub drops a job output that contains any
 * masked value, and it masks every line of a multi-line secret on its own, so a
 * pretty-printed CODEX_AUTH_JSON masks `{` and `}` and would drop every JSON verdict.
 * Base64 has no characters that can match a line of a JSON file.
 */
export function encodeCodexVerdict(json) {
  return Buffer.from(json, "utf8").toString("base64");
}

/** The JSON verdict from `encodeCodexVerdict`, or "" when there is none. */
export function decodeCodexVerdict(encoded) {
  if (typeof encoded !== "string" || encoded.trim() === "") return "";
  return Buffer.from(encoded.trim(), "base64").toString("utf8");
}

/**
 * Whether the Codex run writes auth.json back to CODEX_AUTH_JSON, and as what. The body is
 * one line of JSON: GitHub masks each line of a multi-line secret on its own, so a
 * pretty-printed secret masks `{` and `}`. A seed that is not compact yet is rewritten even
 * when Codex did not refresh its tokens. A file without a ChatGPT refresh token is never
 * written, so a broken run cannot overwrite a working secret.
 */
export function authWriteback({ seed, current }) {
  let auth;
  try {
    auth = JSON.parse(current);
  } catch {
    return { write: false, invalid: true };
  }
  const refresh = auth?.tokens?.refresh_token;
  if (auth?.auth_mode !== "chatgpt" || typeof refresh !== "string" || refresh === "") {
    return { write: false, invalid: true };
  }
  const body = JSON.stringify(auth);
  return body === seed ? { write: false, invalid: false } : { write: true, invalid: false, body };
}

/**
 * What the `Codex Review` check does: 'irrelevant' / 'cached' / 'not-configured' pass
 * without a model call (no stand-in while no Codex auth is set, to save the Claude quota
 * until a contributor is onboarded); 'codex' enforces Codex's verdict (from either
 * account); 'stand-in' runs the Claude pool because no Codex run returned a verdict.
 */
export function codexMode({ relevant, cacheHit, hasAuth, codexVerdict }) {
  if (relevant !== "true") return "irrelevant";
  if (cacheHit === "true") return "cached";
  if (hasAuth !== "true") return "not-configured";
  return parseVerdict(codexVerdict) ? "codex" : "stand-in";
}

const CODEX_COMMENT_MARKER = "<!-- codex-review -->";

/**
 * The sticky Codex comment for a verdict, headed with the commit it reviewed. Runs are never
 * cancelled (they may hold a refreshed auth.json), so one can finish after a newer push: the
 * comment then belongs to the PR's current head, and this run returns `{ post: false }`. The
 * verdict still decides its own commit's check (`enforce` never reads this).
 */
export function codexComment({ verdict, headSha, currentHeadSha }) {
  if (currentHeadSha !== headSha) return { post: false };
  const parsed = parseVerdict(verdict);
  if (!parsed) return { post: false };
  const status = parsed.blocking ? "Blocking" : "Not blocking";
  const body =
    `${CODEX_COMMENT_MARKER}\n### Codex Review\n\nReviewed \`${headSha.slice(0, 7)}\`\n\n` +
    `${parsed.comment ?? ""}\n\n**${status}:** ${parsed.summary}`;
  return { post: true, body };
}

// ---------------------------------------------------------------------------
// Convergence: accepted limits and the round limit
// ---------------------------------------------------------------------------

export const MAINTAINER = "JasonJTW";
export const MAX_BLOCKED_ROUNDS = 5;

const LIMITS_START = /^ {0,3}(?:#{1,6}\s*|\*\*)Accepted limits\b/i;

/** The "Accepted limits" sections of `body`, each up to the next heading. */
function limitSections(body) {
  const sections = [];
  let current = null;
  for (const line of String(body ?? "").split(/\r?\n/)) {
    if (LIMITS_START.test(line)) sections.push((current = [line]));
    else if (/^ {0,3}#{1,6}\s/.test(line)) current = null;
    else current?.push(line);
  }
  return sections.map((lines) => lines.join("\n").trim());
}

/**
 * What the maintainer accepted on the issues a PR closes, as Markdown, or "" for nothing. Only
 * issue text the maintainer wrote counts, and none that someone else ever edited, so a PR's author
 * cannot exempt their own change.
 */
export function acceptedLimits(issues) {
  // The whole edit history: a later edit by the maintainer does not vouch for someone else's.
  // A history too long to have been fetched in full does not count either.
  const own = ({ author, userContentEdits: { totalCount, nodes } }) =>
    author?.login === MAINTAINER &&
    nodes.length === totalCount &&
    nodes.every((edit) => edit.editor?.login === MAINTAINER);
  return issues
    .flatMap((issue) =>
      [issue, ...issue.comments.nodes]
        .filter(own)
        .flatMap((text) => limitSections(text.body))
        .map((section) => `From issue #${issue.number}:\n\n${section}`),
    )
    .join("\n\n");
}

/**
 * How many times a review blocked the PR: its commits with a failed review check. GitHub's
 * "Update branch" merges of main repeat the previous round's findings, so they don't count;
 * other commits made on github.com (web edits, applied suggestions) do.
 */
export function blockedRounds(commits) {
  const updatesBranch = (commit) =>
    commit.committer?.name === "GitHub" &&
    commit.parents.totalCount === 2 &&
    commit.messageHeadline.startsWith("Merge branch 'main' into ");
  return commits.filter(
    ({ commit }) =>
      !updatesBranch(commit) &&
      (commit.statusCheckRollup?.contexts.nodes ?? []).some(
        (check) => / Review$/.test(check.name ?? "") && check.conclusion === "FAILURE",
      ),
  ).length;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const oneLine = (text) => String(text).replace(/[\r\n]+/g, " ").trim();

function setOutput(name, value) {
  const line = `${name}=${value}\n`;
  if (value.includes("\n")) throw new Error(`Output ${name} must be one line`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, line);
  else process.stdout.write(line);
}

function git(...args) {
  const result = spawnSync("git", ["-c", "core.quotepath=off", ...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

function env(name) {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

function pullRequest(repository, number, fields) {
  const [owner, name] = repository.split("/");
  const query = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){${fields}}}}`;
  const result = spawnSync(
    "gh",
    ["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`, "-f", `query=${query}`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(`gh api graphql failed: ${oneLine(result.stderr || result.error)}`);
  return JSON.parse(result.stdout).data.repository.pullRequest;
}

function limits() {
  let text = "";
  try {
    const written = "body author{login} userContentEdits(first:100){totalCount nodes{editor{login}}}";
    const pr = pullRequest(
      env("GITHUB_REPOSITORY"),
      env("PR_NUMBER"),
      `closingIssuesReferences(first:20){nodes{number ${written} comments(last:100){nodes{${written}}}}}`,
    );
    text = acceptedLimits(pr.closingIssuesReferences.nodes);
  } catch (error) {
    // The review still runs, only without the exemptions
    console.log(`::warning::Could not read the accepted limits: ${oneLine(error.message)}`);
  }
  // Always written: a file of this name committed by the PR must not reach the reviewer
  rmSync(env("OUT_FILE"), { force: true, recursive: true });
  writeFileSync(env("OUT_FILE"), `${text || "None."}\n`);
  return 0;
}

function rounds() {
  const pr = Number(process.argv[3]);
  if (!Number.isInteger(pr) || pr <= 0) throw new Error("Usage: review-pool.mjs rounds <pr>");
  const repo = spawnSync("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { encoding: "utf8" });
  if (repo.status !== 0) throw new Error(`gh repo view failed: ${oneLine(repo.stderr)}`);
  const { commits } = pullRequest(
    repo.stdout.trim(),
    pr,
    "commits(last:100){nodes{commit{messageHeadline committer{name} parents{totalCount} statusCheckRollup{contexts(first:100){nodes{... on CheckRun{name conclusion}}}}}}}",
  );
  const count = blockedRounds(commits.nodes);
  console.log(JSON.stringify({ pr, rounds: count, limit: MAX_BLOCKED_ROUNDS, stop: count >= MAX_BLOCKED_ROUNDS }));
  return 0;
}

function plan() {
  const kind = env("KIND");
  const range = `${env("BASE_SHA")}...${env("HEAD_SHA")}`;
  const files = git("diff", "--name-only", range).split("\n").filter(Boolean);
  if (!isRelevant(kind, files)) {
    console.log(`::notice::No changes this ${kind} review covers; skipping review.`);
    setOutput("relevant", "false");
    return 0;
  }
  const diff = git("diff", "--no-color", "--no-ext-diff", range);
  if (process.env.DIFF_FILE) writeFileSync(process.env.DIFF_FILE, diff);
  const standards = KINDS[kind].standards.map((path) => ({
    path,
    content: readFileSync(path, "utf8"),
  }));
  const key = cacheKey({ kind, promptVersion: env("PROMPT_VERSION"), standards, diff });
  const { primary, fallback, preferred } = pickTokens(env("PR_NUMBER"), kind, {
    maintainer: process.env.HAS_MAINTAINER_TOKEN === "true",
    ziyi: process.env.HAS_ZIYI_TOKEN === "true",
  });
  if (!primary && kind !== "codex") {
    console.log(
      "::error::No Claude token is set. Run: claude setup-token, then gh secret set CLAUDE_CODE_OAUTH_TOKEN (see docs/agents/review-workflows.md)",
    );
    return 1;
  }
  if (primary && primary !== preferred) {
    console.log(`::notice::The ${preferred} Claude token is not set; using ${primary} only.`);
  }
  console.log(`Cache key ${key}; Claude tokens: primary=${primary || "none"} fallback=${fallback || "none"}`);
  // claude-code-action's App token is refused while the workflow differs from main
  const workflow = process.env.WORKFLOW_FILE;
  const workflowChanged =
    Boolean(workflow) && spawnSync("git", ["diff", "--quiet", env("BASE_SHA"), "HEAD", "--", workflow]).status !== 0;
  if (workflowChanged) {
    console.log(`::notice::${workflow} differs from main; Claude posts with GITHUB_TOKEN on this PR.`);
  }
  setOutput("relevant", "true");
  setOutput("workflow_changed", String(workflowChanged));
  setOutput("cache_key", key);
  setOutput("primary", primary);
  setOutput("fallback", fallback);
  if (kind === "codex") {
    const accounts = pickCodexAccounts(env("PR_NUMBER"), {
      cyrus: process.env.HAS_CODEX_CYRUS === "true",
      ziyi: process.env.HAS_CODEX_ZIYI === "true",
    });
    if (accounts.primary && accounts.primary !== accounts.preferred) {
      console.log(`::notice::The ${accounts.preferred} Codex auth is not set; using ${accounts.primary} only.`);
    }
    console.log(`Codex accounts: primary=${accounts.primary || "none"} fallback=${accounts.fallback || "none"}`);
    setOutput("codex_primary", accounts.primary);
    setOutput("codex_fallback", accounts.fallback);
  }
  return 0;
}

function retry() {
  const decision = needsRetry({
    outcome: process.env.OUTCOME,
    verdict: process.env.VERDICT,
    fallback: process.env.FALLBACK,
  });
  setOutput("retry", String(decision));
  return 0;
}

function result() {
  const label = env("LABEL");
  const primary = process.env.PRIMARY;
  const fallback = process.env.FALLBACK;
  if (process.env.FALLBACK_RAN === "true") {
    console.log(
      `::warning::${label}: the ${primary} Claude token failed or returned no verdict; reran with the ${fallback} token. Check the ${primary} token.`,
    );
    const verdict = parseVerdict(process.env.FALLBACK_VERDICT);
    setOutput("verdict", verdict ? JSON.stringify(verdict) : "");
    setOutput("token", fallback);
    return 0;
  }
  const verdict = parseVerdict(process.env.PRIMARY_VERDICT);
  setOutput("verdict", verdict ? JSON.stringify(verdict) : "");
  setOutput("token", primary);
  return 0;
}

function scrub() {
  const text = existsSync(env("VERDICT_FILE")) ? readFileSync(env("VERDICT_FILE"), "utf8") : "";
  const verdict = parseVerdict(text);
  if (!verdict) {
    console.log("::warning::Codex returned no verdict.");
    setOutput("verdict", "");
    return 0;
  }
  const serialized = JSON.stringify(verdict);
  // Check the refreshed auth.json and the seed it replaced
  const secrets = secretValues(readFileSync(env("AUTH_FILE"), "utf8"));
  if (process.env.SEED_AUTH_JSON) secrets.push(...secretValues(process.env.SEED_AUTH_JSON));
  if (containsSecret(serialized, secrets)) {
    console.log("::error::Codex output contains a credential from auth.json; discarding it.");
    setOutput("verdict", "");
    return 0;
  }
  setOutput("verdict", encodeCodexVerdict(serialized));
  return 0;
}

function mode() {
  const primary = process.env.CODEX_PRIMARY ?? "";
  const fallback = process.env.CODEX_FALLBACK ?? "";
  const retried = Boolean(process.env.RETRY_RESULT) && process.env.RETRY_RESULT !== "skipped";
  const verdict =
    parseVerdict(decodeCodexVerdict(process.env.CODEX_VERDICT)) ??
    parseVerdict(decodeCodexVerdict(process.env.RETRY_VERDICT));
  const value = codexMode({
    relevant: process.env.RELEVANT,
    cacheHit: process.env.CACHE_HIT,
    hasAuth: String(primary !== ""),
    codexVerdict: verdict ? JSON.stringify(verdict) : "",
  });
  if (value === "not-configured") {
    console.log(
      "::notice::Codex Review is not configured (no Codex auth secret is set); passing without a review. See docs/agents/review-workflows.md.",
    );
  } else if (retried) {
    const result = oneLine(process.env.CODEX_RESULT || "unknown");
    console.log(
      `::warning::Codex Review: the ${primary} Codex run ended '${result}' without a verdict; reran with the ${fallback} account. Check the ${primary} auth and CODEX_AUTH_WRITEBACK_TOKEN.`,
    );
  }
  if (value === "stand-in") {
    const result = oneLine((retried ? process.env.RETRY_RESULT : process.env.CODEX_RESULT) || "unknown");
    const accounts = [primary, fallback].filter(Boolean).join(" and ");
    console.log(
      `::warning::Claude stood in for Codex: the Codex run on ${accounts} ended '${result}' without a verdict. Check their auth secrets and CODEX_AUTH_WRITEBACK_TOKEN.`,
    );
  }
  setOutput("mode", value);
  setOutput("verdict", value === "codex" ? JSON.stringify(verdict) : "");
  return 0;
}

function comment() {
  const headSha = env("HEAD_SHA");
  const currentHeadSha = env("CURRENT_HEAD_SHA");
  const decision = codexComment({ verdict: process.env.VERDICT ?? "", headSha, currentHeadSha });
  if (decision.post) {
    writeFileSync(env("OUT_FILE"), decision.body);
  } else if (currentHeadSha !== headSha) {
    console.log(
      `::notice::PR head moved to ${currentHeadSha.slice(0, 7)}; not overwriting the Codex comment with the review of ${headSha.slice(0, 7)}`,
    );
  }
  setOutput("post", String(decision.post));
  return 0;
}

function enforce() {
  const label = env("LABEL");
  const dir = process.env.VERDICT_DIR || ".review-verdict";
  const file = join(dir, "verdict.json");
  if (process.env.CACHE_HIT === "true") {
    const cached = existsSync(file) ? parseVerdict(readFileSync(file, "utf8")) : null;
    const summary = cached ? `: ${oneLine(cached.summary)}` : "";
    console.log(`::notice::${label}: diff unchanged since a passing review; reusing its verdict${summary}`);
    setOutput("cacheable", "false");
    return 0;
  }
  const verdict = parseVerdict(process.env.VERDICT);
  setOutput("cacheable", "false");
  if (!verdict) {
    // The Claude reviews only: Codex Review is a required check over both standards and
    // fails closed (its own stand-in is Claude), so a Claude outage leaves the PR reviewed.
    if (process.env.DEFER_TO_CODEX === "true") {
      console.log(
        `::warning::${label}: no Claude verdict (Claude quota or outage, see the review step log); deferring to the required Codex Review, which checks the same standard.`,
      );
      return 0;
    }
    console.log(`::error::${label}: no review verdict returned; see the review step log.`);
    return 1;
  }
  if (verdict.blocking) {
    console.log(`::error::Blocking review findings: ${oneLine(verdict.summary)}`);
    return 1;
  }
  // A cached verdict skips the next run's review and its comment, so cache only a verdict
  // whose comment reached the PR. A superseded Codex run leaves the comment alone; the run
  // for the new head then reviews again and posts.
  if (process.env.COMMENT_POSTED === "false") {
    console.log(`${label} passed: ${oneLine(verdict.summary)} (not cached: its comment was not posted)`);
    return 0;
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ blocking: false, summary: verdict.summary }));
  setOutput("cacheable", "true");
  console.log(`${label} passed: ${oneLine(verdict.summary)}`);
  return 0;
}

function writeback() {
  const decision = authWriteback({
    seed: process.env.SEED_AUTH_JSON ?? "",
    current: readFileSync(env("AUTH_FILE"), "utf8"),
  });
  if (decision.invalid) {
    console.log("::warning::Refreshed auth.json is not valid; kept the stored secret.");
  } else if (!decision.write) {
    console.log("auth.json unchanged and compact; nothing to write back.");
  } else {
    writeFileSync(env("OUT_FILE"), decision.body, { mode: 0o600 });
  }
  setOutput("write", String(decision.write));
  return 0;
}

const COMMANDS = {
  plan,
  retry,
  result,
  scrub,
  "codex-mode": mode,
  "codex-comment": comment,
  enforce,
  "auth-writeback": writeback,
  "accepted-limits": limits,
  rounds,
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const command = COMMANDS[process.argv[2]];
  if (!command) {
    console.error(`Usage: node scripts/review-pool.mjs <${Object.keys(COMMANDS).join("|")}>`);
    process.exitCode = 2;
  } else {
    try {
      process.exitCode = command();
    } catch (error) {
      console.log(`::error::${oneLine(error.message)}`);
      process.exitCode = 1;
    }
  }
}

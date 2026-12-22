#!/usr/bin/env node
// Decides whether an E2E run can be skipped. Prints "run" or "skip: <reason>":
//
//   node scripts/e2e-scope.mjs        (stdin: the pre-push refs) the pre-push hook (lefthook.yml)
//   node scripts/e2e-scope.mjs --ci   the PR's merge commit (HEAD) against main (HEAD^1),
//                                     for .github/workflows/e2e.yml
//
// E2E exercises client/ and server/ on the E2E stack. A branch that, compared with where it
// left main, changes only files the stack never loads (docs, workflows, agent skills, the
// mobile app, the repo's own scripts) cannot change its result: the app code under test is main's, which
// passed E2E when it merged (ADR 0006, amendment 2026-12). So the hook skips the 2-4 minute
// local run and CI skips the E2E job. Any other path, an unreadable diff or a crash prints
// "run" or nothing, and E2E runs. E2E_FORCE=1 always runs it.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { gitFiles } from "./check-agent-pr.mjs";

// Paths the E2E stack never reads. Anything not listed here counts as app code.
const OUTSIDE_E2E = [
  /\.md$/,
  /^docs\//,
  /^\.github\//,
  /^\.agents\//,
  /^\.claude\//,
  /^\.codex\//,
  /^lefthook\.yml$/,
  // The Expo app: it imports from client/ and server/, never the other way round
  /^mobile\//,
  // The repo's own tooling scripts; the E2E stack runs only scripts/e2e-lock.sh and
  // scripts/ensure-docker.sh, which stay app paths
  /^scripts\/[^/]+\.(mjs|json)$/,
];

// Inside the patterns above but deciding or running E2E itself: a change to them must show it
// still works, or a broken E2E workflow or skip rule would merge without E2E ever running
const RUNS_E2E = [/^\.github\/workflows\/e2e\.yml$/, /^scripts\/e2e-scope\.mjs$/];

export function touchesE2E(paths) {
  return paths.filter((p) => RUNS_E2E.some((re) => re.test(p)) || !OUTSIDE_E2E.some((re) => re.test(p)));
}

/** "run" or "skip: <reason>" for the pre-push stdin lines `<local ref> <local sha> <remote ref> <remote sha>`. */
export function e2eDecision(stdin, { base = "origin/main", cwd, env = process.env } = {}) {
  if (env.E2E_FORCE === "1") return "run";
  const shas = stdin
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[1])
    .filter((sha) => sha && !/^0+$/.test(sha));
  // Only deletions (or nothing) are being pushed
  if (!shas.length) return "skip: nothing to test (no commits pushed)";
  for (const sha of shas) {
    const app = touchesE2E(gitFiles(base, sha, cwd));
    if (app.length) return "run";
  }
  return `skip: the branch changes nothing the E2E stack loads (only docs, workflows, mobile, agent or repo scripts) since ${base}`;
}

/** CI: the checked-out PR merge commit against its first parent, the main it merges into. */
export function ciDecision({ cwd, env = process.env } = {}) {
  return e2eDecision(`HEAD HEAD - -`, { base: "HEAD^1", cwd, env });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(process.argv[2] === "--ci" ? ciDecision() : e2eDecision(readFileSync(0, "utf8")));
  } catch (error) {
    console.error(`e2e-scope: ${error.message}; running E2E`);
    console.log("run");
  }
}

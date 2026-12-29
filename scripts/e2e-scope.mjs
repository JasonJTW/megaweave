#!/usr/bin/env node
// Decides whether CI can skip the E2E job (.github/workflows/e2e.yml). Compares the PR's merge
// commit (HEAD) with the main it merges into (HEAD^1) and prints "run" or "skip: <reason>".
//
// E2E exercises client/ and server/ on the E2E stack. A PR that changes only files the stack
// never loads (docs, workflows, agent skills, the mobile app, the repo's own scripts) cannot
// change its result: the app code under test is main's, which passed E2E when it merged
// (ADR 0006, amendment 2026-12). Any other path, an unreadable diff or a crash prints "run" or
// nothing, and E2E runs.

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

/** "run" or "skip: <reason>" for the checked-out PR merge commit against its first parent. */
export function e2eDecision({ cwd } = {}) {
  if (touchesE2E(gitFiles("HEAD^1", "HEAD", cwd)).length) return "run";
  return "skip: the PR changes nothing the E2E stack loads (only docs, workflows, mobile, agent or repo scripts)";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(e2eDecision());
  } catch (error) {
    console.error(`e2e-scope: ${error.message}; running E2E`);
    console.log("run");
  }
}

#!/usr/bin/env node
// Decides whether the pre-push hook (lefthook.yml) runs the local E2E suite:
//
//   node scripts/e2e-scope.mjs   (stdin: the pre-push refs) -> prints "run" or "skip: <reason>"
//
// E2E exercises client/ and server/ on the E2E stack. A push whose branch, compared with
// where it left main (`origin/main...<sha>`), changes only files the stack never loads (docs,
// workflows, agent skills, the repo's own scripts) cannot change its result, so the hook skips
// the 2-4 minute run. The E2E required check on the PR still runs every time (ADR 0006).
// Any other path, an unreadable diff or a crash prints "run" or nothing, and the hook runs E2E.
// E2E_FORCE=1 always runs it.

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
  // The repo's own tooling scripts; the E2E stack runs only scripts/e2e-lock.sh and
  // scripts/ensure-docker.sh, which stay app paths
  /^scripts\/[^/]+\.(mjs|json)$/,
];

export function touchesE2E(paths) {
  return paths.filter((p) => !OUTSIDE_E2E.some((re) => re.test(p)));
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
  return `skip: the pushed branch changes nothing the E2E stack loads (only docs, workflows, agent or repo scripts) since ${base}; CI still runs E2E on the PR`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(e2eDecision(readFileSync(0, "utf8")));
  } catch (error) {
    console.error(`e2e-scope: ${error.message}; running E2E`);
    console.log("run");
  }
}

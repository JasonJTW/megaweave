#!/usr/bin/env node
// Runs the server unit tests a commit can affect, for the pre-commit hook (lefthook.yml):
//
//   node scripts/server-tests.mjs <staged files, relative to the repo root>
//
// A commit that changes only server/src/ TypeScript runs the tests that import the changed
// files. Any other input to the suite (config, lockfile, openapi.yaml, data snapshots) runs all
// of it, because Jest only follows imports. CI runs the full suite on every PR.

import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// Tests that read or start src/ files without importing them, so Jest cannot relate them
const UNLINKED_TESTS = ["src/envExample.test.ts", "src/bootValidation.test.ts"];

/** Jest arguments for these changed files, or null when no server test can be affected. */
export function jestArgs(files) {
  // No server unit test reads client/
  const inputs = files.filter((file) => !file.startsWith("client/"));
  if (!inputs.length) return null;
  if (!inputs.every((file) => /^server\/src\/.+\.tsx?$/.test(file))) return [];
  return ["--findRelatedTests", ...inputs.map((file) => file.slice("server/".length)), ...UNLINKED_TESTS];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = jestArgs(process.argv.slice(2));
  if (args) {
    const cwd = new URL("../server/", import.meta.url).pathname;
    process.exitCode = spawnSync("pnpm", ["exec", "jest", ...args], { cwd, stdio: "inherit" }).status ?? 1;
  }
}

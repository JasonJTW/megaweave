// node --test scripts/server-tests.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { jestArgs } from "./server-tests.mjs";

describe("jestArgs", () => {
  it("runs the tests related to changed server sources", () => {
    const args = jestArgs(["server/src/me.ts", "server/src/emails/reset.tsx", "client/app/page.tsx"]);
    assert.deepEqual(args.slice(0, 3), ["--findRelatedTests", "src/me.ts", "src/emails/reset.tsx"]);
  });

  it("adds the tests Jest cannot relate through imports, and they exist", () => {
    const unlinked = jestArgs(["server/src/me.ts"]).slice(2);
    assert.deepEqual(unlinked, [
      "src/envExample.test.ts",
      "src/bootValidation.test.ts",
      "src/scripts/benchmark.test.ts",
    ]);
    for (const file of unlinked) assert.ok(existsSync(new URL(`../server/${file}`, import.meta.url)), file);
  });

  it("runs the whole suite when anything else it depends on changed", () => {
    for (const file of [
      "server/openapi.yaml",
      "server/.env.example",
      "server/pnpm-lock.yaml",
      "server/jest.config.js",
      "server/src/jest.setup.ts",
      "docs/notes/data/snapshot.json",
      "Makefile",
    ]) {
      assert.deepEqual(jestArgs(["server/src/me.ts", file]), [], file);
    }
  });

  it("skips the server suite for a client-only commit", () => {
    assert.equal(jestArgs(["client/app/page.tsx", "client/package.json"]), null);
  });
});

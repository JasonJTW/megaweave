import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { logged, type RunLogEntry } from "../src/runLog.ts";
import { readJsonl, runFiles, writeJsonl } from "../src/runs.ts";
import { tempDir } from "./helpers.ts";

test("every command appends a line with its summary and a copy of the agent's file", async () => {
  const dir = tempDir();
  writeJsonl(path.join(dir, runFiles.judgements(1)), [{ sourceId: "1", decision: "skip", skipReason: "closed" }]);
  const result = await logged(dir, { command: "sync", args: [] }, async () => ({ created: [] }));
  //* A re-run replaces judgements.jsonl; the first run's copy stays in the log
  writeJsonl(path.join(dir, runFiles.judgements(1)), [{ sourceId: "2", decision: "skip", skipReason: "other" }]);
  await logged(dir, { command: "sync", args: [] }, async () => ({ created: [] }));

  assert.deepEqual(result, { created: [] });
  const lines = readJsonl<RunLogEntry>(path.join(dir, runFiles.runLog));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].ok, true);
  assert.deepEqual(lines[0].summary, { created: [] });
  assert.deepEqual(lines[0].files, { "judgements.jsonl": [{ sourceId: "1", decision: "skip", skipReason: "closed" }] });
  assert.deepEqual(lines[1].files, { "judgements.jsonl": [{ sourceId: "2", decision: "skip", skipReason: "other" }] });
  assert.ok(lines[0].durationMs >= 0 && !Number.isNaN(Date.parse(lines[0].at)));
});

test("a failing command is logged with its error and still fails", async () => {
  const dir = tempDir();
  await assert.rejects(
    logged(dir, { command: "scrape", args: ["--max-posts", "5"] }, async () => {
      throw new Error("Facebook asks to sign in again");
    }),
    /sign in again/,
  );
  const [line] = readJsonl<RunLogEntry>(path.join(dir, runFiles.runLog));
  assert.equal(line.ok, false);
  assert.deepEqual(line.args, ["--max-posts", "5"]);
  assert.equal(line.error?.message, "Facebook asks to sign in again");
  assert.equal(line.files, undefined);
});

test("a log that cannot be written leaves the command's result and error alone", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const missing = path.join(tempDir(), "gone");
  assert.deepEqual(await logged(missing, { command: "recheck-apply", args: [] }, async () => ({ closed: ["1"] })), { closed: ["1"] });
  await assert.rejects(
    logged(missing, { command: "sync", args: [] }, async () => {
      throw new Error("API 502");
    }),
    /API 502/,
  );
});

test("a malformed judgement line is kept as its text beside the valid ones, and a corrected retry adds a line", async () => {
  const dir = tempDir();
  const file = path.join(dir, runFiles.judgements(1));
  writeFileSync(file, '{"sourceId":"1","decision":"skip","skipReason":"closed"}\n{"sourceId":"2","decision":\n');
  await logged(dir, { command: "sync", args: [] }, async () => ({ invalid: ["2"] }));
  writeFileSync(file, '{"sourceId":"1","decision":"skip","skipReason":"closed"}\n{"sourceId":"2","decision":"skip","skipReason":"other"}\n');
  await logged(dir, { command: "sync", args: [] }, async () => ({ invalid: [] }));

  const [first, retry] = readJsonl<RunLogEntry>(path.join(dir, runFiles.runLog));
  assert.deepEqual(first.files, {
    "judgements.jsonl": [{ sourceId: "1", decision: "skip", skipReason: "closed" }, { unparsable: '{"sourceId":"2","decision":' }],
  });
  assert.equal((retry.files?.["judgements.jsonl"] ?? []).length, 2);
});

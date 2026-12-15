import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { findTranscripts, sumUsage } from "../src/usage.ts";
import { tempDir } from "./helpers.ts";

const assistant = (id: string, timestamp: string, usage: object, model = "claude-opus-5-5") =>
  JSON.stringify({ type: "assistant", timestamp, message: { id, model, usage } });

test("a run's tokens are summed once per message, from its start, across the session and its subagents", () => {
  const configDir = tempDir();
  const project = path.join(configDir, "projects", "-repo");
  mkdirSync(path.join(project, "s1", "subagents"), { recursive: true });
  const usage = { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50 };
  writeFileSync(
    path.join(project, "s1.jsonl"),
    [
      assistant("m0", "2026-12-15T04:00:00Z", usage), // before the run
      JSON.stringify({ type: "user", timestamp: "2026-12-15T05:00:01Z", message: { role: "user" } }),
      assistant("m1", "2026-12-15T05:00:02Z", usage),
      assistant("m1", "2026-12-15T05:00:02Z", usage), // the same message's next content block
      '{"type":"assistant","timest', // cut off mid-write
      assistant("m2", "2026-12-15T05:01:00Z", { input_tokens: 1, output_tokens: 10 }),
    ].join("\n"),
  );
  writeFileSync(path.join(project, "s1", "subagents", "agent-a.jsonl"), assistant("m3", "2026-12-15T05:02:00Z", usage, "claude-haiku-5-5"));
  writeFileSync(path.join(project, "other.jsonl"), assistant("x", "2026-12-15T05:00:00Z", usage));

  const transcripts = findTranscripts(configDir, "s1");
  assert.deepEqual(transcripts, [path.join(project, "s1.jsonl"), path.join(project, "s1", "subagents", "agent-a.jsonl")]);

  const result = sumUsage(transcripts, new Date("2026-12-15T05:00:00Z"));
  assert.equal(result.messages, 3);
  assert.deepEqual(result.total, { input: 5, cacheCreation: 200, cacheRead: 2000, output: 110 });
  assert.deepEqual(result.byModel["claude-haiku-5-5"], { input: 2, cacheCreation: 100, cacheRead: 1000, output: 50 });
});

test("no transcript is found for an unknown session", () => {
  assert.deepEqual(findTranscripts(tempDir(), "nope"), []);
});

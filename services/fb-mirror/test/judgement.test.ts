import assert from "node:assert/strict";
import { test } from "node:test";
import { validatePostJudgements, validateRecheckJudgements } from "../src/judgement.ts";

const CATEGORIES = new Set([1, 2, 3]);
const jsonl = (...rows: unknown[]) => rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n");
const mirror = (sourceId: string, extra: Record<string, unknown> = {}) => ({
  sourceId,
  decision: "mirror",
  type: "share",
  categoryId: 2,
  conditionLevel: 3,
  locationQuery: "捷運古亭站",
  ...extra,
});

test("valid mirror, skip and refetch judgements pass", () => {
  const { valid, errors } = validatePostJudgements(
    jsonl(mirror("11111"), { sourceId: "22222", decision: "skip", skipReason: "closed" }, { sourceId: "33333", decision: "refetch" }),
    ["11111", "22222", "33333"],
    CATEGORIES,
    { allowRefetch: true },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(valid.map((j) => j.decision), ["mirror", "skip", "refetch"]);
});

test("locationQuery may be omitted or null", () => {
  const { valid, errors } = validatePostJudgements(
    jsonl(mirror("11111", { locationQuery: null }), { ...mirror("22222"), locationQuery: undefined }),
    ["11111", "22222"],
    CATEGORIES,
    { allowRefetch: true },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(valid.map((j) => j.decision === "mirror" && j.locationQuery), [null, null]);
});

test("each invalid field is reported and its Source Post left out", () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [mirror("11111", { type: "gift" }), /type/],
    [mirror("11111", { categoryId: 9 }), /categoryId/],
    [mirror("11111", { conditionLevel: 6 }), /conditionLevel/],
    [mirror("11111", { conditionLevel: 2.5 }), /conditionLevel/],
    [mirror("11111", { locationQuery: "" }), /locationQuery/],
    [mirror("11111", { locationQuery: "地".repeat(101) }), /locationQuery/],
    [mirror("11111", { title: "rewritten" }), /unknown fields: title/],
    [{ sourceId: "11111", decision: "skip", skipReason: "boring" }, /skipReason/],
    [{ sourceId: "11111", decision: "maybe" }, /decision/],
    [{ sourceId: "abc", decision: "refetch" }, /sourceId/],
  ];
  for (const [row, message] of cases) {
    const { valid, errors } = validatePostJudgements(jsonl(row), ["11111"], CATEGORIES, { allowRefetch: true });
    assert.deepEqual(valid, [], JSON.stringify(row));
    assert.match(errors.join("\n"), message, JSON.stringify(row));
  }
});

test("refetch is refused in round 2", () => {
  const { valid, errors } = validatePostJudgements(jsonl({ sourceId: "11111", decision: "refetch" }), ["11111"], CATEGORIES, {
    allowRefetch: false,
  });
  assert.deepEqual(valid, []);
  assert.match(errors[0], /already re-fetched/);
});

test("missing, duplicate, unknown and unparsable judgements are errors", () => {
  const { valid, errors } = validatePostJudgements(
    jsonl(mirror("11111"), mirror("11111"), mirror("99999"), "{not json"),
    ["11111", "22222"],
    CATEGORIES,
    { allowRefetch: true },
  );
  assert.deepEqual(valid, []);
  assert.deepEqual(errors, [
    "line 2: 11111 is judged more than once",
    "line 3: 99999 is not a candidate",
    "line 4: not valid JSON",
    "22222: no judgement",
  ]);
});

test("a source id that is a prefix of another is not confused with it", () => {
  const { valid, errors } = validatePostJudgements(
    jsonl(mirror("123456", { type: "gift" }), mirror("12345")),
    ["12345", "123456"],
    CATEGORIES,
    { allowRefetch: true },
  );
  assert.deepEqual(valid.map((j) => j.sourceId), ["12345"]);
  assert.equal(errors.length, 1);
});

test("re-check judgements must cover each re-checked Source Post once", () => {
  const { valid, errors } = validateRecheckJudgements(
    jsonl(
      { sourceId: "11111", sourceStatus: "closed" },
      { sourceId: "22222", sourceStatus: "maybe" },
      { sourceId: "44444", sourceStatus: "open" },
      { sourceId: "11111", sourceStatus: "open" },
    ),
    ["11111", "22222", "33333"],
  );
  //* 11111 is judged both closed and open: neither is trusted
  assert.deepEqual(valid, []);
  assert.deepEqual(errors, [
    "line 2: sourceStatus must be open or closed",
    "line 3: sourceId is not a re-checked Source Post",
    "line 4: 11111 is judged more than once",
    "33333: no judgement",
  ]);
});

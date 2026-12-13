// node --test .agents/skills/audit/scripts/*.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  blockedBy,
  citedPaths,
  findOverlaps,
  markerKey,
  overlapReason,
  parseSource,
  substitute,
  titleSimilarity,
  withMarker,
} from "./issues.mjs";

const SOURCE = `
=== staging-keys | bug, ready-for-agent | fix(posts): validate stagingKeys on Post create
## Problem
\`server/src/posts.ts:77, 292\` accepts any key.

## Acceptance criteria
- [ ] rejected

## Blocked by
{{pool}}
=== pool | bug,ready-for-agent | fix(posts): release the transaction connection
Body of pool.
`;

describe("parseSource", () => {
  it("splits candidates on header lines and keeps bodies", () => {
    const [a, b] = parseSource(SOURCE);
    assert.equal(a.key, "staging-keys");
    assert.deepEqual(a.labels, ["bug", "ready-for-agent"]);
    assert.equal(a.title, "fix(posts): validate stagingKeys on Post create");
    assert.match(a.body, /^## Problem/);
    assert.match(a.body, /\{\{pool\}\}$/);
    assert.equal(b.body, "Body of pool.");
  });

  it("rejects a key used twice", () => {
    assert.throws(() => parseSource("=== a | bug | x\n=== a | bug | y\n"), /duplicate key/);
  });
});

describe("citedPaths", () => {
  it("collects files with their line numbers", () => {
    assert.deepEqual(citedPaths("`server/src/posts.ts:77, 292` and `server/src/orgItems.ts:58`, plus `client/hooks/useChat.ts`"), {
      "server/src/posts.ts": [77, 292],
      "server/src/orgItems.ts": [58],
      "client/hooks/useChat.ts": [],
    });
  });

  it("reads no line number out of the file name itself", () => {
    assert.deepEqual(citedPaths("docs/adr/0011-db-tests.md"), { "docs/adr/0011-db-tests.md": [] });
  });

  it("ignores URLs' hosts and bare words", () => {
    assert.deepEqual(citedPaths("see https://github.com/o/r/blob/x.md and the queue, then ./server/src/queue/queues.ts:302-326"), {
      "server/src/queue/queues.ts": [302, 326],
    });
  });
});

describe("overlapReason", () => {
  const item = (title, text) => ({ title, paths: citedPaths(text) });

  it("flags two citations of one file within NEAR_LINES", () => {
    assert.match(
      overlapReason(item("a", "server/src/posts.ts:80"), item("b", "server/src/posts.ts:77")),
      /both cite server\/src\/posts\.ts near line 80/,
    );
  });

  it("does not flag the same file far apart with unrelated titles", () => {
    assert.equal(
      overlapReason(item("stagingKeys accept any key", "server/src/posts.ts:80"), item("page limit unbounded", "server/src/posts.ts:400")),
      null,
    );
  });

  it("flags a similar title with no shared file", () => {
    assert.match(
      overlapReason(item("updateUserStats reads a missing column", ""), item("fix(stats): updateUserStats reads a missing column", "")),
      /similar title/,
    );
  });

  it("flags the same file plus a loosely similar title", () => {
    assert.match(
      overlapReason(item("chat socket reconnect loses rooms", "client/hooks/useChat.ts"), item("socket reconnect drops typing state", "client/hooks/useChat.ts")),
      /same file/,
    );
  });

  it("titleSimilarity ignores stopwords and punctuation", () => {
    assert.equal(titleSimilarity("fix: the `refund` job", "refund job"), 2 / 3);
  });
});

describe("findOverlaps", () => {
  const known = [
    { number: 253, title: "fix(posts): validate stagingKeys", state: "OPEN", paths: { "server/src/posts.ts": [77] } },
    { number: 12, title: "dark mode", state: "CLOSED", stateReason: "NOT_PLANNED", paths: {} },
  ];

  it("reports an unacknowledged overlap with a known issue", () => {
    const [r] = findOverlaps(parseSource("=== k | bug | stagingKeys\nsee server/src/posts.ts:80\n"), known);
    assert.deepEqual(r.hits.map((h) => [h.ref, h.state, h.acknowledged]), [["#253", "open", false]]);
  });

  it("counts a mention of the issue number as acknowledged, but not a longer number", () => {
    const ack = findOverlaps(parseSource("=== k | bug | x\nserver/src/posts.ts:80. Differs from #253: edit path.\n"), known);
    assert.equal(ack[0].hits[0].acknowledged, true);
    const other = findOverlaps(parseSource("=== k | bug | x\nserver/src/posts.ts:80 #2530\n"), known);
    assert.equal(other[0].hits[0].acknowledged, false);
  });

  it("labels a not-planned overlap so a rejected idea is not refiled", () => {
    const [r] = findOverlaps(parseSource("=== k | enhancement | Dark mode\n"), known);
    assert.deepEqual(r.hits.map((h) => [h.ref, h.state]), [["#12", "closed: not planned"]]);
  });

  it("reports overlaps between candidates, acknowledged from either side", () => {
    const src = "=== a | bug | x\nserver/src/db.ts:10\n=== b | bug | y\nserver/src/db.ts:12, see {{a}}\n";
    const [a, b] = findOverlaps(parseSource(src), []);
    assert.deepEqual([a.hits[0].ref, a.hits[0].acknowledged], ["{{b}}", true]);
    assert.deepEqual([b.hits[0].ref, b.hits[0].acknowledged], ["{{a}}", true]);
  });
});

describe("filing helpers", () => {
  it("substitutes known keys and leaves unknown ones", () => {
    assert.equal(substitute("after {{a}} and {{b}}", { a: 7 }), "after #7 and {{b}}");
  });

  it("reads blockers only from the Blocked by section", () => {
    const body = "## Problem\nsee #1\n\n## Blocked by\n- #215\n- #253, #215\n\n## Out of scope\n#9";
    assert.deepEqual(blockedBy(body), [215, 253]);
    assert.deepEqual(blockedBy("## Blocked by\nNone"), []);
    assert.deepEqual(blockedBy("## Blocked by\n#3"), [3]);
  });

  it("round-trips the audit-key marker", () => {
    assert.equal(markerKey(withMarker("body", "staging-keys")), "staging-keys");
    assert.equal(markerKey("no marker"), null);
  });
});

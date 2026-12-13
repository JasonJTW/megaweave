// node --test .agents/skills/audit/scripts/*.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOLD_LABEL,
  blockedBy,
  citedPaths,
  fileIssues,
  findOverlaps,
  marker,
  overlapReason,
  parseSource,
  runId,
  snapshot,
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

  it("keeps hidden, dynamic and route-group directory segments", () => {
    assert.deepEqual(citedPaths("`client/app/[locale]/page.tsx:20`, client/app/(auth)/login/page.tsx and .agents/skills/x.md"), {
      "client/app/[locale]/page.tsx": [20],
      "client/app/(auth)/login/page.tsx": [],
      ".agents/skills/x.md": [],
    });
  });

  it("leaves surrounding parentheses and Markdown link text out of the path", () => {
    assert.deepEqual(citedPaths("(server/src/a.ts:3) and [link](server/b.ts)"), { "server/src/a.ts": [3], "server/b.ts": [] });
  });

  it("takes a root-level file with a line number or alone in backticks, not prose", () => {
    assert.deepEqual(citedPaths("`AGENTS.md:20`, lefthook.yml:44 and `README.md`; Next.js, e.g. this, example.com/x"), {
      "AGENTS.md": [20],
      "lefthook.yml": [44],
      "README.md": [],
    });
  });

  it("takes hidden and extensionless root files when cited explicitly", () => {
    assert.deepEqual(citedPaths("`Makefile:62`, Makefile:70, `.gitignore`, .env.example:3, `LICENSE`; port:3000, localhost:3000, Error:500, Makefile"), {
      Makefile: [62, 70],
      ".gitignore": [],
      ".env.example": [3],
      LICENSE: [],
    });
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

  it("round-trips the audit-key marker with its run", () => {
    assert.deepEqual(marker(withMarker("body", "2026-12-14-abc123", "staging-keys")), { run: "2026-12-14-abc123", key: "staging-keys" });
    assert.equal(marker("no marker"), null);
  });
});

// An in-memory GitHub: just the gh calls issues.mjs makes. `failCreatesAfter` makes the next
// create past that count throw, as an interrupted run would.
class FakeTracker {
  constructor(issues = []) {
    this.issues = issues.map((i) => ({ state: "OPEN", stateReason: null, labels: [], blockedBy: [], author: "someone", ...i }));
    this.creates = 0;
    this.failCreatesAfter = Infinity;
    this.failWhen = () => false;
    this.gh = this.gh.bind(this);
  }
  get(n) {
    return this.issues.find((i) => i.number === Number(n));
  }
  gh(args, input) {
    const [a, b, c] = args;
    if (this.failWhen(args)) throw new Error("interrupted");
    if (a === "repo") return JSON.stringify({ nameWithOwner: "o/r" });
    if (a === "api" && b === "user") return JSON.stringify({ login: "me" });
    if (a === "issue" && b === "list") {
      return JSON.stringify(
        this.issues.map(({ blockedBy, labels, author, ...i }) => ({ ...i, author: { login: author }, labels: labels.map((name) => ({ name })) })),
      );
    }
    if (a === "issue" && b === "create") {
      if (this.creates >= this.failCreatesAfter) throw new Error("interrupted");
      this.creates++;
      const labels = args.flatMap((x, i) => (args[i - 1] === "--label" ? [x] : []));
      const number = Math.max(0, ...this.issues.map((i) => i.number)) + 1;
      this.issues.push({ number, title: args[3], body: input, state: "OPEN", stateReason: null, labels, blockedBy: [], author: "me" });
      return `https://github.com/o/r/issues/${number}\n`;
    }
    if (a === "issue" && b === "view") {
      const i = this.get(c);
      return JSON.stringify({ body: i.body, labels: i.labels.map((name) => ({ name })) });
    }
    if (a === "issue" && b === "edit") {
      const i = this.get(c);
      args.forEach((flag, k) => {
        if (flag === "--body-file") i.body = input;
        if (flag === "--add-label" && !i.labels.includes(args[k + 1])) i.labels.push(args[k + 1]);
        if (flag === "--remove-label") i.labels = i.labels.filter((l) => l !== args[k + 1]);
      });
      return "";
    }
    if (a === "api" && b === "--method") {
      const [, n, id] = /issues\/(\d+)\/dependencies\/blocked_by(?:\/(\d+))?$/.exec(args[3]);
      const issue = this.get(n);
      if (c === "POST") {
        const blocker = Number(args[5].split("=")[1]) - 1000;
        // Like GitHub, refuse an edge that closes a cycle.
        const reaches = (from, seen = new Set()) =>
          from === issue.number || (!seen.has(from) && (seen.add(from), this.get(from).blockedBy.some((x) => reaches(x, seen))));
        if (reaches(blocker)) throw new Error("dependency cycle");
        issue.blockedBy.push(blocker);
      }
      if (c === "DELETE") issue.blockedBy = issue.blockedBy.filter((x) => x !== Number(id) - 1000);
      return "{}";
    }
    if (a === "api") {
      const dep = /issues\/(\d+)\/dependencies\/blocked_by$/.exec(b);
      if (dep) return JSON.stringify(this.get(dep[1]).blockedBy.map((number) => ({ number, id: number + 1000 })));
      return JSON.stringify({ id: Number(/issues\/(\d+)$/.exec(b)[1]) + 1000 });
    }
    throw new Error(`unexpected gh ${args.join(" ")}`);
  }
}

function audit(tracker, source) {
  const dir = mkdtempSync(join(tmpdir(), "audit-"));
  const path = join(dir, "issues.md");
  writeFileSync(path, source);
  const run = (fn) => fn({ gh: tracker.gh, dir, source: path, log: () => {} });
  run(snapshot);
  return { dir, file: () => run(fileIssues), edit: (next) => writeFileSync(path, next) };
}

const TWO = `=== pool | bug,ready-for-agent | fix(db): release the transaction connection
## Problem
server/src/services/postService.ts:240

## Acceptance criteria
- [ ] x

## Blocked by
None
=== retry | bug,ready-for-agent | fix(queue): retry failed image jobs
## Problem
server/src/queue/jobs/postImage.ts:61

## Acceptance criteria
- [ ] x

## Blocked by
{{pool}}
`;

describe("fileIssues", () => {
  it("files every candidate, resolves placeholders and blockers, and lifts the hold", () => {
    const t = new FakeTracker();
    assert.equal(audit(t, TWO).file(), true);
    const [pool, retry] = t.issues;
    assert.match(retry.body, /## Blocked by\n#1\n/);
    assert.deepEqual(retry.blockedBy, [1]);
    assert.deepEqual([pool.labels, retry.labels], [["bug", "ready-for-agent"], ["bug", "ready-for-agent"]]);
  });

  it("files nothing when a duplicate was opened after the snapshot", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    t.issues.push({ number: 50, title: "DB connection held", body: "server/src/services/postService.ts:250", state: "OPEN", labels: [], blockedBy: [] });
    assert.equal(a.file(), false);
    assert.equal(t.issues.length, 1);
  });

  it("leaves an interrupted filing held, and a rerun finishes it without duplicates", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    t.failCreatesAfter = 1;
    assert.throws(() => a.file(), /interrupted/);
    assert.deepEqual(t.issues.map((i) => i.labels.includes(HOLD_LABEL)), [true]);
    t.failCreatesAfter = Infinity;
    assert.equal(a.file(), true);
    assert.equal(t.issues.length, 2);
    assert.deepEqual(t.issues.map((i) => i.labels.includes(HOLD_LABEL)), [false, false]);
    assert.deepEqual(t.issues[1].blockedBy, [1]);
  });

  it("files nothing while a {{key}} names a candidate deleted during deduplication", () => {
    const t = new FakeTracker();
    const withoutPool = TWO.slice(TWO.indexOf("=== retry"));
    assert.equal(audit(t, withoutPool).file(), false);
    assert.equal(t.issues.length, 0);
  });

  it("corrects a held issue's labels when the candidate was relabelled after an interruption", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    t.failCreatesAfter = 1;
    assert.throws(() => a.file(), /interrupted/);
    t.failCreatesAfter = Infinity;
    a.edit(TWO.replace("=== pool | bug,ready-for-agent | fix(db)", "=== pool | bug,ready-for-human | decide(db)"));
    assert.equal(a.file(), true);
    assert.deepEqual(t.issues[0].labels, ["bug", "ready-for-human"]);
    assert.deepEqual(t.issues[1].labels, ["bug", "ready-for-agent"]);
  });

  it("drops a blocker removed from the source before a retry", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    t.failWhen = (args) => args.includes("--remove-label");
    assert.throws(() => a.file(), /interrupted/);
    assert.deepEqual(t.issues[1].blockedBy, [1]);
    t.failWhen = () => false;
    a.edit(TWO.replace("## Blocked by\n{{pool}}", "## Blocked by\nNone"));
    assert.equal(a.file(), true);
    assert.deepEqual(t.issues[1].blockedBy, []);
    assert.equal(t.issues[1].labels.includes(HOLD_LABEL), false);
  });

  it("reverses a dependency on retry without forming a cycle", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    t.failWhen = (args) => args.includes("--remove-label");
    assert.throws(() => a.file(), /interrupted/);
    assert.deepEqual([t.issues[0].blockedBy, t.issues[1].blockedBy], [[], [1]]);
    t.failWhen = () => false;
    a.edit(TWO.replace("## Blocked by\n{{pool}}", "## Blocked by\nNone").replace("## Blocked by\nNone\n=== retry", "## Blocked by\n{{retry}}\n=== retry"));
    assert.equal(a.file(), true);
    assert.deepEqual([t.issues[0].blockedBy, t.issues[1].blockedBy], [[2], []]);
  });

  it("leaves an issue released before the interruption as the maintainer edited it", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    t.failWhen = (args) => args.includes("--remove-label") && args[2] === "2";
    assert.throws(() => a.file(), /interrupted/);
    assert.equal(t.issues[0].labels.includes(HOLD_LABEL), false);
    const edited = t.issues[0].body.replace("- [ ] x", "- [ ] tightened by the maintainer");
    t.issues[0].body = edited;
    t.failWhen = () => false;
    assert.equal(a.file(), true);
    assert.equal(t.issues[0].body, edited);
    assert.equal(t.issues[1].labels.includes(HOLD_LABEL), false);
  });

  it("files keys that shadow Object.prototype members", () => {
    const t = new FakeTracker();
    const src = "=== constructor | bug | first thing\nbody a\n=== toString | bug | second thing\nafter {{constructor}}\n";
    assert.equal(audit(t, src).file(), true);
    assert.deepEqual(t.issues.map((i) => i.number), [1, 2]);
    assert.match(t.issues[1].body, /after #1\n/);
  });

  it("gates an issue left under a key renamed after an interruption", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    t.failCreatesAfter = 1;
    assert.throws(() => a.file(), /interrupted/);
    t.failCreatesAfter = Infinity;
    a.edit(TWO.replaceAll("pool", "conn"));
    assert.equal(a.file(), false);
    assert.equal(t.issues.length, 1);
  });

  it("ignores a copied marker on someone else's issue when recovering", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    t.failCreatesAfter = 1;
    assert.throws(() => a.file(), /interrupted/);
    t.failCreatesAfter = Infinity;
    t.issues.push({ number: 9, title: "hello", body: withMarker("hi", runId(a.dir), "retry"), state: "OPEN", stateReason: null, labels: [], blockedBy: [], author: "eve" });
    assert.equal(a.file(), true);
    const retry = t.issues.find((i) => i.author === "me" && marker(i.body)?.key === "retry");
    assert.equal(retry.number, 10);
    assert.deepEqual(retry.blockedBy, [1]);
    assert.equal(t.get(9).body, withMarker("hi", runId(a.dir), "retry"));
  });

  it("stops when two of your issues claim one key", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    const body = withMarker("x", runId(a.dir), "pool");
    for (const number of [3, 4]) t.issues.push({ number, title: `t${number}`, body, state: "OPEN", stateReason: null, labels: [], blockedBy: [], author: "me" });
    assert.throws(() => a.file(), /several issues carry/);
  });

  it("gates a new candidate against evidence a maintainer added to a released issue", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    t.failWhen = (args) => args.includes("--remove-label") && args[2] === "2";
    assert.throws(() => a.file(), /interrupted/);
    t.issues[0].body = t.issues[0].body.replace("- [ ] x", "- [ ] x\n\nAlso seen at server/src/utils/db.ts:30.");
    t.failWhen = () => false;
    a.edit(`${TWO}=== dbcfg | bug,ready-for-agent | fix(config): session time zone\nserver/src/utils/db.ts:35\n`);
    assert.equal(a.file(), false);
    assert.equal(t.issues.length, 2);
  });

  it("lets a retry through when a filed issue's candidate already named the overlapping one", () => {
    const t = new FakeTracker();
    const src = "=== a | bug | fix(db): leak in pool\nserver/src/db.ts:10, unlike {{b}}\n=== b | bug | fix(db): slow pool start\nserver/src/db.ts:12\n";
    const a = audit(t, src);
    t.failCreatesAfter = 1;
    assert.throws(() => a.file(), /interrupted/);
    t.failCreatesAfter = Infinity;
    assert.equal(a.file(), true);
    assert.deepEqual(t.issues.map((i) => i.number), [1, 2]);
    assert.match(t.issues[0].body, /unlike #2/);
  });

  it("resumes after bodies were resolved, keeping an acknowledgement made with {{key}}", () => {
    const t = new FakeTracker();
    const src = "=== a | bug | fix(db): leak in pool\nserver/src/db.ts:10, unlike {{b}}\n=== b | bug | fix(db): slow pool start\nserver/src/db.ts:12\n";
    const a = audit(t, src);
    t.failWhen = (args) => args.includes("--remove-label");
    assert.throws(() => a.file(), /interrupted/);
    assert.match(t.issues[0].body, /unlike #2/);
    t.failWhen = () => false;
    assert.equal(a.file(), true);
    assert.deepEqual(t.issues.map((i) => i.labels.includes(HOLD_LABEL)), [false, false]);
  });

  it("leaves a released issue alone after a maintainer puts needs-triage back on it", () => {
    const t = new FakeTracker();
    const a = audit(t, TWO);
    t.failWhen = (args) => args.includes("--remove-label") && args[2] === "2";
    assert.throws(() => a.file(), /interrupted/);
    const edited = t.issues[0].body.replace("- [ ] x", "- [ ] tightened by the maintainer");
    t.issues[0].body = edited;
    t.issues[0].labels.push(HOLD_LABEL);
    t.failWhen = () => false;
    a.edit(TWO.replace("fix(db): release the transaction connection", "fix(db): release the pooled connection"));
    assert.equal(a.file(), true);
    assert.equal(t.issues[0].body, edited);
    assert.deepEqual(t.issues[0].labels, ["bug", "ready-for-agent", HOLD_LABEL]);
    assert.equal(t.issues[1].labels.includes(HOLD_LABEL), false);
  });

  it("leaves a finished candidate that asked for needs-triage alone on a rerun", () => {
    const t = new FakeTracker();
    const a = audit(t, "=== q | enhancement,needs-triage | maybe\nbody\n");
    a.file();
    t.issues[0].body = t.issues[0].body.replace("body", "maintainer notes");
    a.edit("=== q | enhancement,needs-triage | maybe\nnew body\n");
    assert.equal(a.file(), true);
    assert.match(t.issues[0].body, /^maintainer notes/);
  });

  it("keeps the hold on a candidate that asked for needs-triage", () => {
    const t = new FakeTracker();
    audit(t, "=== q | enhancement,needs-triage | maybe\nbody\n").file();
    assert.deepEqual(t.issues[0].labels, ["enhancement", "needs-triage"]);
  });

  it("never resolves a key to an earlier audit's issue", () => {
    const old = withMarker("old body", "2026-11-01-aaaaaa", "pool");
    const t = new FakeTracker([{ number: 7, title: "unrelated old work", body: old, state: "CLOSED", stateReason: "COMPLETED" }]);
    const a = audit(t, TWO);
    assert.notEqual(runId(a.dir), "2026-11-01-aaaaaa");
    assert.equal(a.file(), true);
    assert.equal(t.get(7).body, old);
    assert.deepEqual(t.issues.slice(1).map((i) => marker(i.body).key), ["pool", "retry"]);
  });
});

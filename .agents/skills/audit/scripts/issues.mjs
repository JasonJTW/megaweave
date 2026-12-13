#!/usr/bin/env node
// Deterministic steps of an audit (.agents/skills/audit/SKILL.md): the known-issue snapshot,
// the duplicate gate, and idempotent filing. <dir> is the audit's working directory; it holds
// the audit's run id (run.json), so keep it until filing is done.
//
//   node .agents/skills/audit/scripts/issues.mjs snapshot <dir>
//        -> writes <dir>/known.md (one line per issue, open and closed, with the paths it cites)
//           and <dir>/known.json; the auditors read known.md
//   node .agents/skills/audit/scripts/issues.mjs check <source.md> <dir>
//        -> lists, per candidate, the existing issues and other candidates it overlaps;
//           exits 1 while any overlap is unacknowledged (the candidate never mentions #n / {{key}})
//   node .agents/skills/audit/scripts/issues.mjs file <source.md> <dir>
//        -> refreshes the snapshot and reruns check, then creates each candidate not yet filed by
//           this run (found by the <!-- audit-key: <run>/<key> --> marker), held with needs-triage;
//           resolves {{key}} placeholders, adds the native blocked_by edges listed under
//           "## Blocked by", and only then lifts the hold, so an interrupted filing leaves nothing
//           a contributor agent can claim. Rerun it after any failure.
//
// Source format: each candidate starts with a header line `=== <key> | <label,label> | <title>`,
// and its body runs to the next header. Exported logic is covered by issues.test.mjs, the gh side
// through a fake tracker.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Lines apart within which two citations of one file count as the same spot.
export const NEAR_LINES = 40;
// Title similarity (Jaccard over word tokens) that flags an overlap on its own,
// and the lower bar that flags it when the two also cite the same file.
export const TITLE_ALONE = 0.5;
export const TITLE_WITH_FILE = 0.25;

const STOPWORDS = new Set(
  "a an and are as at be by for from in into is it its not of on or the to when with without".split(" "),
);
// A directory segment may be hidden (.agents), dynamic ([locale]) or a route group ((auth)).
const PATH_RE =
  /(?<![\w/.-])((?:(?:\([\w.-]+\)|[\w.[\]@-]+)\/)+[\w.[\]@-]+\.[a-z]{1,5})(?::(\d+)(?:[-,]\s*(\d+))*)?/g;
// A root-level file counts when it carries a line number or sits alone in backticks, so prose like
// "Next.js" or "e.g." is not taken for a file: one with an extension (AGENTS.md), a hidden one
// (.gitignore), or an extensionless one named like a file (Makefile, Dockerfile, LICENSE).
const ROOT_RE = /(?<![\w/.:-])(\.?[\w-][\w.@-]*)(?::(\d+)(?:[-,]\s*(\d+))*)?(?![\w/.-])/g;
const ROOT_NAME = /^(?:\.[\w-].*|.*\.[a-z]{1,5}|[A-Z][a-z]*file|[A-Z][A-Z_]+)$/;
const MARKER_RE = /<!-- audit-key: ([\w-]+)\/([\w-]+) -->/;
// Held on every issue until its body and blockers are complete; the contributor picker skips it.
export const HOLD_LABEL = "needs-triage";

export function parseSource(text) {
  const candidates = [];
  let current = null;
  for (const line of text.split("\n")) {
    const header = /^=== ([\w-]+) \| ([^|]*) \| (.+)$/.exec(line);
    if (header) {
      current = {
        key: header[1],
        labels: header[2].split(",").map((l) => l.trim()).filter(Boolean),
        title: header[3].trim(),
        lines: [],
      };
      candidates.push(current);
    } else if (current) current.lines.push(line);
  }
  const seen = new Set();
  return candidates.map(({ lines, ...c }) => {
    if (seen.has(c.key)) throw new Error(`duplicate key in source: ${c.key}`);
    seen.add(c.key);
    return { ...c, body: lines.join("\n").trim() };
  });
}

// { "server/src/posts.ts": [77, 292], "client/hooks/useChat.ts": [] } — a file cited without
// a line number gets an empty list.
export function citedPaths(text) {
  const paths = {};
  const add = (m, file) => {
    paths[file] ??= [];
    for (const n of m[0].slice(m[1].length).matchAll(/[:,-]\s*(\d+)/g)) paths[file].push(Number(n[1]));
  };
  const src = text ?? "";
  for (const m of src.matchAll(PATH_RE)) add(m, m[1].replace(/^\.\//, ""));
  for (const m of src.matchAll(ROOT_RE)) {
    const quoted = src[m.index - 1] === "`" && src[m.index + m[0].length] === "`";
    if ((m[2] || quoted) && ROOT_NAME.test(m[1])) add(m, m[1]);
  }
  return paths;
}

export function titleTokens(title) {
  return new Set(
    title
      .toLowerCase()
      .replace(/[`'"()[\]{}:,.]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOPWORDS.has(w)),
  );
}

export function titleSimilarity(a, b) {
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared);
}

// Why two items look like the same problem, or null. Items: { title, paths }.
export function overlapReason(a, b) {
  const sim = titleSimilarity(a.title, b.title);
  const shared = Object.keys(a.paths).filter((f) => f in b.paths);
  for (const f of shared) {
    const near = a.paths[f].find((la) => b.paths[f].some((lb) => Math.abs(la - lb) <= NEAR_LINES));
    if (near !== undefined) return `both cite ${f} near line ${near}`;
  }
  if (sim >= TITLE_ALONE) return `similar title (${sim.toFixed(2)})`;
  if (shared.length && sim >= TITLE_WITH_FILE) return `same file ${shared[0]} and similar title (${sim.toFixed(2)})`;
  return null;
}

export function mentions(body, ref) {
  return new RegExp(`${ref.replace(/[{}]/g, "\\$&")}(?!\\d)`).test(body);
}

// Overlaps of every candidate with known issues and with the other candidates.
// known: [{ number, title, state, stateReason, paths }]
// own: key → issue number this audit already filed for that candidate. Each such issue is compared,
// as it stands on the tracker, with every candidate but its own. The two candidates naming each
// other's key in the source acknowledges it like naming its number; the source, not the issue,
// since filing turns {{key}} into #n.
export function findOverlaps(candidates, known, own = {}) {
  const items = candidates.map((c) => ({ ...c, paths: citedPaths(c.body) }));
  const ownerOf = new Map(Object.entries(own).map(([key, n]) => [n, key]));
  return items.map((c) => {
    const hits = [];
    for (const k of known) {
      const owner = ownerOf.get(k.number);
      if (owner === c.key) continue;
      const reason = overlapReason(c, k);
      if (reason) {
        const ref = `#${k.number}`;
        const ownerBody = items.find((o) => o.key === owner)?.body ?? "";
        const acknowledged =
          mentions(c.body, ref) || (owner !== undefined && (mentions(c.body, `{{${owner}}}`) || mentions(ownerBody, `{{${c.key}}}`)));
        hits.push({ ref, title: k.title, state: stateLabel(k), reason, acknowledged });
      }
    }
    for (const o of items) {
      if (o.key === c.key) continue;
      const reason = overlapReason(c, o);
      if (reason) {
        const ref = `{{${o.key}}}`;
        const acknowledged = mentions(c.body, ref) || mentions(o.body, `{{${c.key}}}`);
        hits.push({ ref, title: o.title, state: "candidate", reason, acknowledged });
      }
    }
    return { key: c.key, title: c.title, hits };
  });
}

export function stateLabel(issue) {
  if (issue.state === "OPEN") return "open";
  return issue.stateReason === "NOT_PLANNED" ? "closed: not planned" : "closed: completed";
}

// {{key}} references that name no candidate, e.g. one deleted or merged during deduplication.
export function unknownRefs(candidates) {
  const keys = new Set(candidates.map((c) => c.key));
  return candidates.flatMap((c) =>
    [...c.body.matchAll(/\{\{([\w-]+)\}\}/g)].filter((m) => !keys.has(m[1])).map((m) => ({ key: c.key, ref: m[1] })),
  );
}

export function substitute(body, numbers) {
  return body.replace(/\{\{([\w-]+)\}\}/g, (whole, key) => (Object.hasOwn(numbers, key) ? `#${numbers[key]}` : whole));
}

export function blockedBy(body) {
  const section = /^##\s*Blocked by\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(body);
  if (!section) return [];
  return [...new Set([...section[1].matchAll(/#(\d+)/g)].map((m) => Number(m[1])))];
}

export function withMarker(body, run, key) {
  return `${body}\n\n<!-- audit-key: ${run}/${key} -->`;
}

// { run, key } of the audit that filed this issue, or null.
export function marker(body) {
  const m = MARKER_RE.exec(body ?? "");
  return m ? { run: m[1], key: m[2] } : null;
}

// --- gh side -------------------------------------------------------------------------------
// Every function below takes `gh(args, stdin?) -> stdout`, so the tests can swap in a fake tracker.

export function realGh(args, input) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
  });
}

// This audit's id, created on first use. Markers carry it, so a key reused by a later audit
// never resolves to an earlier audit's issue.
export function runId(dir) {
  const file = join(dir, "run.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")).id;
  const id = `${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString("hex")}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ id }));
  return id;
}

function listIssues(gh) {
  const fields = "number,title,state,stateReason,labels,body,author";
  return JSON.parse(gh(["issue", "list", "--state", "all", "--limit", "5000", "--json", fields]));
}

export function snapshot({ gh, dir, log = console.log }) {
  runId(dir);
  const known = listIssues(gh).map((i) => ({
    number: i.number,
    title: i.title,
    state: i.state,
    stateReason: i.stateReason,
    labels: i.labels.map((l) => l.name),
    paths: citedPaths(i.body),
  }));
  writeFileSync(join(dir, "known.json"), JSON.stringify(known, null, 2));
  const lines = known.map((k) => {
    const paths = Object.entries(k.paths).map(([f, ls]) => (ls.length ? `${f}:${ls.join(",")}` : f));
    return `#${k.number} [${stateLabel(k)}] ${k.title}${paths.length ? ` — ${paths.join(" ")}` : ""}`;
  });
  writeFileSync(join(dir, "known.md"), `${lines.join("\n")}\n`);
  log(`${known.length} issues → ${join(dir, "known.md")}`);
  return known;
}

// key → issue number of what this audit filed, written the moment each issue is created. A
// null-prototype object, so keys such as `constructor` are never taken for filed.
export function readFiled(dir) {
  const file = join(dir, "filed.json");
  return Object.assign(Object.create(null), existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
}

function writeFiled(dir, filed) {
  writeFileSync(join(dir, "filed.json"), JSON.stringify(filed, null, 2));
}

// Keys whose issue this audit has finished and handed to the tracker (<dir>/done.json). A finished
// issue is never touched again, whatever labels it carries later.
function readDone(dir) {
  const file = join(dir, "done.json");
  return new Set(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
}

function writeDone(dir, done) {
  writeFileSync(join(dir, "done.json"), JSON.stringify([...done], null, 2));
}

export function check({ dir, source, log = console.log }) {
  const known = JSON.parse(readFileSync(join(dir, "known.json"), "utf8"));
  const candidates = parseSource(readFileSync(source, "utf8"));
  // A candidate's own issue, filed by this audit, would overlap with it: only that pair is exempt.
  // Every other candidate meets the issue as it stands, maintainer edits included, and an issue
  // filed under a key the source no longer has (renamed, deleted) is checked like any other.
  const filed = readFiled(dir);
  const own = Object.fromEntries(candidates.filter((c) => Object.hasOwn(filed, c.key)).map((c) => [c.key, filed[c.key]]));
  const report = findOverlaps(candidates, known, own);
  let open = 0;
  for (const r of report) {
    if (!r.hits.length) continue;
    log(`\n${r.key}: ${r.title}`);
    for (const h of r.hits) {
      if (!h.acknowledged) open++;
      log(`  ${h.acknowledged ? "ok " : "!! "} ${h.ref} [${h.state}] ${h.title} — ${h.reason}`);
    }
  }
  const dangling = unknownRefs(candidates);
  if (dangling.length) log("");
  for (const d of dangling) log(`!!  {{${d.ref}}} in ${d.key} names no candidate: point it at the one that survived, or at #n`);
  open += dangling.length;
  log(`\n${candidates.length} candidates, ${open} unresolved problem(s).`);
  return open === 0;
}

// filed.json, checked against the tracker, plus any issue created but not recorded before an
// interruption. Markers are visible and copyable, so only an issue opened by the account running
// the audit can claim one, and two such issues claiming the same key stop the run.
function recoverFiled({ gh, dir, run, candidates }) {
  const me = JSON.parse(gh(["api", "user"])).login;
  const issues = listIssues(gh);
  const filed = readFiled(dir);
  for (const [key, n] of Object.entries(filed)) {
    const m = marker(issues.find((i) => i.number === n)?.body);
    if (m?.run !== run || m.key !== key) throw new Error(`filed.json maps ${key} to #${n}, which does not carry ${run}/${key}`);
  }
  for (const c of candidates) {
    if (Object.hasOwn(filed, c.key)) continue;
    const claims = issues.filter((i) => i.author?.login === me && marker(i.body)?.run === run && marker(i.body).key === c.key);
    if (claims.length > 1) throw new Error(`several issues carry ${run}/${c.key}: ${claims.map((i) => `#${i.number}`).join(" ")}`);
    if (claims.length) filed[c.key] = claims[0].number;
  }
  writeFiled(dir, filed);
  return filed;
}

// Returns false, filing nothing, while the refreshed gate finds an unacknowledged overlap.
export function fileIssues({ gh, dir, source, log = console.log }) {
  // Issues opened while the auditors worked count too.
  snapshot({ gh, dir, log });
  const run = runId(dir);
  const candidates = parseSource(readFileSync(source, "utf8"));
  const filed = recoverFiled({ gh, dir, run, candidates });
  if (!check({ dir, source, log })) return false;
  const repo = JSON.parse(gh(["repo", "view", "--json", "nameWithOwner"])).nameWithOwner;

  // Pass 1: create every candidate not yet filed, held. Bodies keep their {{key}} placeholders,
  // since a candidate may reference one filed after it.
  for (const c of candidates) {
    if (c.key in filed) continue;
    const args = ["issue", "create", "--title", c.title, "--body-file", "-"];
    for (const l of new Set([...c.labels, HOLD_LABEL])) args.push("--label", l);
    const url = gh(args, withMarker(c.body, run, c.key)).trim();
    filed[c.key] = Number(url.split("/").pop());
    writeFiled(dir, filed);
    log(`#${filed[c.key]} ${c.title}`);
  }

  // Only an issue the audit has not finished is its alone: passes 2 and 3 make it match the source
  // (body, labels, blockers), so a retry carries corrections made to issues.md after an
  // interruption. A finished issue belongs to the tracker and is left as it is, maintainer edits
  // and a re-applied needs-triage included. Finished means recorded in done.json, or found without
  // the hold (released just before an interruption kept it from being recorded).
  const done = readDone(dir);
  const held = candidates.filter((c) => {
    if (done.has(c.key)) return false;
    const current = JSON.parse(gh(["issue", "view", String(filed[c.key]), "--json", "body,labels"]));
    c.current = { body: current.body, labels: current.labels.map((l) => l.name) };
    if (c.current.labels.includes(HOLD_LABEL)) return true;
    done.add(c.key);
    return false;
  });
  writeDone(dir, done);

  // Pass 2: labels, and placeholders → issue numbers.
  for (const c of held) {
    const n = String(filed[c.key]);
    const have = c.current.labels;
    const want = new Set([...c.labels, HOLD_LABEL]);
    const edits = [
      ...[...want].filter((l) => !have.includes(l)).flatMap((l) => ["--add-label", l]),
      ...have.filter((l) => !want.has(l)).flatMap((l) => ["--remove-label", l]),
    ];
    if (edits.length) gh(["issue", "edit", n, ...edits]);
    const body = withMarker(substitute(c.body, filed), run, c.key);
    if (c.current.body.trim() !== body.trim()) gh(["issue", "edit", n, "--body-file", "-"], body);
  }

  // Pass 3: native blocked_by edges. Every obsolete edge goes before any new one is added, since
  // GitHub rejects a cycle: a dependency reversed in the source would otherwise form one.
  const edges = held.map((c) => {
    const n = filed[c.key];
    const path = `repos/${repo}/issues/${n}/dependencies/blocked_by`;
    return { n, path, have: JSON.parse(gh(["api", path])), want: blockedBy(substitute(c.body, filed)) };
  });
  for (const { n, path, have, want } of edges) {
    for (const i of have.filter((i) => !want.includes(i.number))) {
      gh(["api", "--method", "DELETE", `${path}/${i.id}`]);
      log(`#${n} no longer blocked by #${i.number}`);
    }
  }
  for (const { n, path, have, want } of edges) {
    for (const b of want) {
      if (have.some((i) => i.number === b)) continue;
      const { id } = JSON.parse(gh(["api", `repos/${repo}/issues/${b}`]));
      gh(["api", "--method", "POST", path, "-F", `issue_id=${id}`]);
      log(`#${n} blocked by #${b}`);
    }
  }

  // Pass 4: every body and edge is in place; lift the hold unless the candidate asked for it.
  for (const c of held) {
    if (!c.labels.includes(HOLD_LABEL)) gh(["issue", "edit", String(filed[c.key]), "--remove-label", HOLD_LABEL]);
    done.add(c.key);
    writeDone(dir, done);
  }
  log(`\nFiled: ${candidates.map((c) => `#${filed[c.key]}`).join(" ")}`);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "snapshot" && a) snapshot({ gh: realGh, dir: a });
  else if (cmd === "check" && a && b) process.exit(check({ dir: b, source: a }) ? 0 : 1);
  else if (cmd === "file" && a && b) {
    if (!fileIssues({ gh: realGh, dir: b, source: a })) {
      console.error("Resolve every !! overlap first: drop the duplicate, or name the issue in the body and say how this one differs.");
      process.exit(1);
    }
  } else {
    console.error("usage: issues.mjs snapshot <dir> | check <source.md> <dir> | file <source.md> <dir>");
    process.exit(2);
  }
}

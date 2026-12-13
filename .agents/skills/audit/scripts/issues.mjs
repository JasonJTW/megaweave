#!/usr/bin/env node
// Deterministic steps of an audit (.agents/skills/audit/SKILL.md): the known-issue snapshot,
// the duplicate gate, and filing. <dir> is the audit's working directory; keep it until filing is
// done, since it records the audit's run id (run.json) and what was filed (filed.json).
//
//   node .agents/skills/audit/scripts/issues.mjs snapshot <dir>
//        -> writes <dir>/known.md (one line per issue, open and closed, with the paths it cites)
//           and <dir>/known.json; the auditors read known.md
//   node .agents/skills/audit/scripts/issues.mjs check <source.md> <dir>
//        -> lists, per candidate, the existing issues and other candidates it overlaps, plus
//           {{key}} references to a candidate not above it and agent-ready candidates without
//           acceptance criteria; exits 1 while any of these is unresolved
//   node .agents/skills/audit/scripts/issues.mjs file <source.md> <dir>
//        -> refreshes the snapshot and reruns check, then files the candidates in order. Each one is
//           created under needs-triage, gets its blocked-by edges, loses the hold, and is recorded
//           in filed.json, after which it is never edited again. A rerun resumes with the next
//           candidate; it adopts an issue left half-filed by an interruption only while that issue
//           still matches its candidate exactly, and otherwise stops for a human.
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
// own: key → issue number this audit filed (or started) for that candidate. Each such issue is compared,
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

// {{key}} references to no candidate, or to one below the referencing candidate. Filing goes top to
// bottom and resolves every reference at creation, so each must name a candidate above it.
export function badRefs(candidates) {
  const above = new Set();
  return candidates.flatMap((c) => {
    const bad = [...c.body.matchAll(/\{\{([\w-]+)\}\}/g)].filter((m) => !above.has(m[1])).map((m) => ({ key: c.key, ref: m[1] }));
    above.add(c.key);
    return bad;
  });
}

// The contributor picker takes an agent-ready issue only with an acceptance-criteria heading.
export function missingCriteria(candidates) {
  return candidates.filter((c) => c.labels.includes("ready-for-agent") && !/^##\s*Acceptance criteria\s*$/im.test(c.body)).map((c) => c.key);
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

// Listing every issue with its body runs to megabytes, past execFileSync's 1 MiB default.
export const GH_MAX_BUFFER = 512 * 1024 * 1024;

export function realGh(args, input, bin = "gh") {
  return execFileSync(bin, args, {
    encoding: "utf8",
    input,
    maxBuffer: GH_MAX_BUFFER,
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

// known.json: { me, issues }, me being the account running the audit. Only its issues can carry
// this audit's marker: markers are visible text anyone can copy.
export function snapshot({ gh, dir, log = console.log }) {
  runId(dir);
  const me = JSON.parse(gh(["api", "user"])).login;
  const issues = listIssues(gh).map((i) => ({
    number: i.number,
    title: i.title,
    state: i.state,
    stateReason: i.stateReason,
    labels: i.labels.map((l) => l.name),
    author: i.author?.login ?? null,
    audit: marker(i.body),
    paths: citedPaths(i.body),
  }));
  writeFileSync(join(dir, "known.json"), JSON.stringify({ me, issues }, null, 2));
  const lines = issues.map((k) => {
    const paths = Object.entries(k.paths).map(([f, ls]) => (ls.length ? `${f}:${ls.join(",")}` : f));
    return `#${k.number} [${stateLabel(k)}] ${k.title}${paths.length ? ` — ${paths.join(" ")}` : ""}`;
  });
  writeFileSync(join(dir, "known.md"), `${lines.join("\n")}\n`);
  log(`${issues.length} issues → ${join(dir, "known.md")}`);
}

// key → issue number of what this audit filed. A null-prototype object, so keys such as
// `constructor` are never taken for filed.
function readFiled(dir) {
  const file = join(dir, "filed.json");
  return Object.assign(Object.create(null), existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
}

export function check({ dir, source, log = console.log }) {
  const { me, issues } = JSON.parse(readFileSync(join(dir, "known.json"), "utf8"));
  const candidates = parseSource(readFileSync(source, "utf8"));
  const run = runId(dir);
  // A candidate's own issue would overlap with it, so only that pair is exempt: the issue filed
  // for it, or one this audit started for it before an interruption. Every other candidate meets
  // the issue as it stands, and an issue started under a key the source no longer has is checked
  // like any other.
  const filed = readFiled(dir);
  const keys = new Set(candidates.map((c) => c.key));
  const own = Object.create(null);
  for (const i of issues) {
    if (i.author === me && i.audit?.run === run && keys.has(i.audit.key)) own[i.audit.key] = i.number;
  }
  for (const c of candidates) if (Object.hasOwn(filed, c.key)) own[c.key] = filed[c.key];
  let open = 0;
  for (const r of findOverlaps(candidates, issues, own)) {
    if (!r.hits.length) continue;
    log(`\n${r.key}: ${r.title}`);
    for (const h of r.hits) {
      if (!h.acknowledged) open++;
      log(`  ${h.acknowledged ? "ok " : "!! "} ${h.ref} [${h.state}] ${h.title} — ${h.reason}`);
    }
  }
  const problems = [
    ...badRefs(candidates).map((d) => `{{${d.ref}}} in ${d.key} names no candidate above it: point it at one above, or at #n`),
    ...missingCriteria(candidates).map((key) => `${key} is ready-for-agent but has no "## Acceptance criteria" section`),
  ];
  if (problems.length) log("");
  for (const p of problems) log(`!!  ${p}`);
  open += problems.length;
  log(`\n${candidates.length} candidates, ${open} unresolved problem(s).`);
  return open === 0;
}

// Returns false, filing nothing, while the refreshed gate finds a problem. Throws on an issue it
// cannot account for, leaving it to a human.
export function fileIssues({ gh, dir, source, log = console.log }) {
  // Issues opened while the auditors worked count too.
  snapshot({ gh, dir, log });
  if (!check({ dir, source, log })) return false;
  const run = runId(dir);
  const candidates = parseSource(readFileSync(source, "utf8"));
  const { me } = JSON.parse(readFileSync(join(dir, "known.json"), "utf8"));
  const issues = listIssues(gh);
  const repo = JSON.parse(gh(["repo", "view", "--json", "nameWithOwner"])).nameWithOwner;
  const filed = readFiled(dir);

  for (const c of candidates) {
    if (Object.hasOwn(filed, c.key)) continue;
    const body = withMarker(substitute(c.body, filed), run, c.key);
    const labels = [...new Set([...c.labels, HOLD_LABEL])];

    // An issue this audit created for the candidate before an interruption: adopt it only while its
    // title, body and labels are still what filing would give it now, with or without the hold
    // (an interruption can fall just after the hold was lifted).
    const started = issues.filter((i) => i.author?.login === me && marker(i.body)?.run === run && marker(i.body).key === c.key);
    if (started.length > 1) throw new Error(`several issues carry ${run}/${c.key}: ${started.map((i) => `#${i.number}`).join(" ")}`);
    let n;
    if (started.length) {
      const i = started[0];
      const have = i.labels.map((l) => l.name);
      const sameLabels = (want) => have.length === new Set(want).size && want.every((l) => have.includes(l));
      const same = i.title === c.title && i.body.trim() === body.trim() && (sameLabels(labels) || sameLabels(c.labels));
      if (!same) {
        throw new Error(
          `#${i.number} was started for ${c.key} before an interruption and no longer matches it: finish or close it by hand, then record it in filed.json`,
        );
      }
      n = i.number;
    } else {
      const args = ["issue", "create", "--title", c.title, "--body-file", "-"];
      for (const l of labels) args.push("--label", l);
      n = Number(gh(args, body).trim().split("/").pop());
    }

    // Blockers name existing issues or candidates above this one, all filed by now, so no edge can
    // close a cycle.
    const path = `repos/${repo}/issues/${n}/dependencies/blocked_by`;
    const have = JSON.parse(gh(["api", path])).map((i) => i.number);
    for (const b of blockedBy(body)) {
      if (have.includes(b)) continue;
      const { id } = JSON.parse(gh(["api", `repos/${repo}/issues/${b}`]));
      gh(["api", "--method", "POST", path, "-F", `issue_id=${id}`]);
    }
    if (!c.labels.includes(HOLD_LABEL)) gh(["issue", "edit", String(n), "--remove-label", HOLD_LABEL]);
    filed[c.key] = n;
    writeFileSync(join(dir, "filed.json"), JSON.stringify(filed, null, 2));
    log(`#${n} ${c.title}`);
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
      console.error("Resolve every !! line first (see step 5 of the skill), then rerun.");
      process.exit(1);
    }
  } else {
    console.error("usage: issues.mjs snapshot <dir> | check <source.md> <dir> | file <source.md> <dir>");
    process.exit(2);
  }
}

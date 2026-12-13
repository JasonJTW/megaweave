#!/usr/bin/env node
// Deterministic steps of an audit (.agents/skills/audit/SKILL.md): the known-issue snapshot,
// the duplicate gate, and idempotent filing. <dir> is the audit's working directory.
//
//   node .agents/skills/audit/scripts/issues.mjs snapshot <dir>
//        -> writes <dir>/known.md (one line per issue, open and closed, with the paths it cites)
//           and <dir>/known.json; the auditors read known.md
//   node .agents/skills/audit/scripts/issues.mjs check <source.md> <dir>
//        -> lists, per candidate, the existing issues and other candidates it overlaps;
//           exits 1 while any overlap is unacknowledged (the candidate never mentions #n / {{key}})
//   node .agents/skills/audit/scripts/issues.mjs file <source.md> <dir>
//        -> runs check, then creates each candidate (skipping keys already filed: <dir>/state.json
//           and the <!-- audit-key: --> marker in every issue body), resolves {{key}} placeholders,
//           and adds the native blocked_by edges listed under "## Blocked by"
//
// Source format: each candidate starts with a header line `=== <key> | <label,label> | <title>`,
// and its body runs to the next header. Pure logic is exported and covered by issues.test.mjs.

import { execFileSync } from "node:child_process";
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
const PATH_RE = /(?<![\w/.-])((?:\.\/)?(?:[\w-]+\/)+[\w.[\]()@-]+\.[a-z]{1,5})(?::(\d+)(?:[-,]\s*(\d+))*)?/g;
const MARKER_RE = /<!-- audit-key: ([\w-]+) -->/;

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
  for (const m of (text ?? "").matchAll(PATH_RE)) {
    const file = m[1].replace(/^\.\//, "");
    paths[file] ??= [];
    for (const n of m[0].slice(m[1].length).matchAll(/[:,-]\s*(\d+)/g)) paths[file].push(Number(n[1]));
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
export function findOverlaps(candidates, known) {
  const items = candidates.map((c) => ({ ...c, paths: citedPaths(c.body) }));
  return items.map((c) => {
    const hits = [];
    for (const k of known) {
      const reason = overlapReason(c, k);
      if (reason) {
        const ref = `#${k.number}`;
        hits.push({ ref, title: k.title, state: stateLabel(k), reason, acknowledged: mentions(c.body, ref) });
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

export function substitute(body, numbers) {
  return body.replace(/\{\{([\w-]+)\}\}/g, (whole, key) => (key in numbers ? `#${numbers[key]}` : whole));
}

export function blockedBy(body) {
  const section = /^##\s*Blocked by\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(body);
  if (!section) return [];
  return [...new Set([...section[1].matchAll(/#(\d+)/g)].map((m) => Number(m[1])))];
}

export function withMarker(body, key) {
  return `${body}\n\n<!-- audit-key: ${key} -->`;
}

export function markerKey(body) {
  return MARKER_RE.exec(body ?? "")?.[1] ?? null;
}

// --- gh side -------------------------------------------------------------------------------

function gh(args, input) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
  });
}

function allIssues() {
  const fields = "number,title,state,stateReason,labels,body";
  return JSON.parse(gh(["issue", "list", "--state", "all", "--limit", "5000", "--json", fields]));
}

function snapshot(dir) {
  mkdirSync(dir, { recursive: true });
  const known = allIssues().map((i) => ({
    number: i.number,
    title: i.title,
    state: i.state,
    stateReason: i.stateReason,
    labels: i.labels.map((l) => l.name),
    auditKey: markerKey(i.body),
    paths: citedPaths(i.body),
  }));
  writeFileSync(join(dir, "known.json"), JSON.stringify(known, null, 2));
  const lines = known.map((k) => {
    const paths = Object.entries(k.paths).map(([f, ls]) => (ls.length ? `${f}:${ls.join(",")}` : f));
    return `#${k.number} [${stateLabel(k)}] ${k.title}${paths.length ? ` — ${paths.join(" ")}` : ""}`;
  });
  writeFileSync(join(dir, "known.md"), `${lines.join("\n")}\n`);
  console.log(`${known.length} issues → ${join(dir, "known.md")}`);
}

function check(source, dir) {
  const known = JSON.parse(readFileSync(join(dir, "known.json"), "utf8"));
  const candidates = parseSource(readFileSync(source, "utf8"));
  // Candidates this audit already filed would otherwise overlap with themselves.
  const keys = new Set(candidates.map((c) => c.key));
  const ours = new Set(Object.values(readState(dir)));
  const report = findOverlaps(candidates, known.filter((k) => !ours.has(k.number) && !keys.has(k.auditKey)));
  let open = 0;
  for (const r of report) {
    if (!r.hits.length) continue;
    console.log(`\n${r.key}: ${r.title}`);
    for (const h of r.hits) {
      if (!h.acknowledged) open++;
      console.log(`  ${h.acknowledged ? "ok " : "!! "} ${h.ref} [${h.state}] ${h.title} — ${h.reason}`);
    }
  }
  console.log(`\n${candidates.length} candidates, ${open} unacknowledged overlap(s).`);
  return open === 0;
}

function readState(dir) {
  const file = join(dir, "state.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

function file(source, dir) {
  if (!check(source, dir)) {
    console.error("Resolve every !! overlap first: drop the duplicate, or name the issue in the body and say how this one differs.");
    process.exit(1);
  }
  const candidates = parseSource(readFileSync(source, "utf8"));
  const repo = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).trim();
  const state = readState(dir);
  const save = () => writeFileSync(join(dir, "state.json"), JSON.stringify(state, null, 2));
  for (const i of allIssues()) {
    const key = markerKey(i.body);
    if (key && !(key in state)) state[key] = i.number;
  }
  save();

  // Pass 1: create every candidate not yet filed. Bodies keep their {{key}} placeholders,
  // since a candidate may reference one filed after it.
  for (const c of candidates) {
    if (c.key in state) continue;
    const args = ["issue", "create", "--title", c.title, "--body-file", "-"];
    for (const l of c.labels) args.push("--label", l);
    const url = gh(args, withMarker(c.body, c.key)).trim();
    state[c.key] = Number(url.split("/").pop());
    save();
    console.log(`#${state[c.key]} ${c.title}`);
  }

  // Pass 2: placeholders → issue numbers.
  for (const c of candidates) {
    const body = withMarker(substitute(c.body, state), c.key);
    const current = JSON.parse(gh(["issue", "view", String(state[c.key]), "--json", "body"])).body;
    if (current.trim() !== body.trim()) gh(["issue", "edit", String(state[c.key]), "--body-file", "-"], body);
  }

  // Pass 3: native blocked_by edges.
  for (const c of candidates) {
    const n = state[c.key];
    const have = new Set(
      JSON.parse(gh(["api", `repos/${repo}/issues/${n}/dependencies/blocked_by`])).map((i) => i.number),
    );
    for (const b of blockedBy(substitute(c.body, state))) {
      if (have.has(b)) continue;
      const id = gh(["api", `repos/${repo}/issues/${b}`, "--jq", ".id"]).trim();
      gh(["api", "--method", "POST", `repos/${repo}/issues/${n}/dependencies/blocked_by`, "-F", `issue_id=${id}`]);
      console.log(`#${n} blocked by #${b}`);
    }
  }
  console.log(`\nFiled: ${candidates.map((c) => `#${state[c.key]}`).join(" ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "snapshot" && a) snapshot(a);
  else if (cmd === "check" && a && b) process.exit(check(a, b) ? 0 : 1);
  else if (cmd === "file" && a && b) file(a, b);
  else {
    console.error("usage: issues.mjs snapshot <dir> | check <source.md> <dir> | file <source.md> <dir>");
    process.exit(2);
  }
}

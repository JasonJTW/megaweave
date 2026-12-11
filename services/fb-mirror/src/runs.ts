//* Each day's files live in runs/<YYYY-MM-DD>/ (Taipei date) and are deleted after 30 days.
//* They are the hand-off between the script and the agent, and the only local state.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export const KEEP_DAYS = 30;

/** Files in a run folder. Round 2 holds Source Posts the agent asked to re-fetch. */
export const runFiles = {
  candidates: (round: number) => (round === 1 ? "candidates.jsonl" : `candidates.${round}.jsonl`),
  judgements: (round: number) => (round === 1 ? "judgements.jsonl" : `judgements.${round}.jsonl`),
  syncReport: (round: number) => (round === 1 ? "sync-report.json" : `sync-report.${round}.json`),
  scrapeReport: "scrape-report.json",
  categories: "categories.json",
  recheck: "recheck.jsonl",
  recheckJudgements: "recheck-judgements.jsonl",
  recheckReport: "recheck-report.json",
  recheckApplyReport: "recheck-apply-report.json",
  images: "images",
} as const;

export function taipeiDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(now);
}

export function runDir(dataDir: string, date: string = taipeiDate()): string {
  const dir = path.join(dataDir, "runs", date);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Deletes run folders older than KEEP_DAYS; returns the dates deleted */
export function pruneRuns(dataDir: string, now: Date = new Date()): string[] {
  const runsDir = path.join(dataDir, "runs");
  if (!existsSync(runsDir)) return [];
  const cutoff = taipeiDate(new Date(now.getTime() - KEEP_DAYS * 24 * 60 * 60 * 1000));
  const deleted: string[] = [];
  for (const name of readdirSync(runsDir)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(name) && name < cutoff) {
      rmSync(path.join(runsDir, name), { recursive: true, force: true });
      deleted.push(name);
    }
  }
  return deleted.sort();
}

export function writeJsonl(file: string, rows: unknown[]): void {
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : ""));
}

export function readJsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

export function writeJson(file: string, value: unknown): void {
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

/**
 * Source Posts the agent already decided not to mirror in a kept run (closed, not an offer,
 * other). They are not shown to the agent again. `incomplete` is retried: a later scrape may
 * expand the post fully. Only skips that sync validated count, so they are read from its
 * reports rather than from the agent's own judgements.
 */
export function previouslySkipped(dataDir: string): Set<string> {
  const runsDir = path.join(dataDir, "runs");
  const skipped = new Set<string>();
  if (!existsSync(runsDir)) return skipped;
  for (const date of readdirSync(runsDir)) {
    const dir = path.join(runsDir, date);
    for (const name of readdirSync(dir).filter((n) => /^sync-report(\.\d+)?\.json$/.test(n))) {
      try {
        const report = readJson<{ skipped?: { sourceId: string; skipReason: string }[] }>(path.join(dir, name));
        for (const { sourceId, skipReason } of report.skipped ?? []) {
          if (skipReason !== "incomplete") skipped.add(sourceId);
        }
      } catch {
        //* An unreadable report remembers nothing: its Source Posts are judged again
      }
    }
  }
  return skipped;
}

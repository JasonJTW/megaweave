//* Each day's files live in runs/<YYYY-MM-DD>/ (Taipei date) and are deleted after 30 days.
//* They are the hand-off between the script and the agent, and the only local state.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export const KEEP_DAYS = 30;

/** Files in a run folder. Round 2 holds Source Posts the agent asked to re-fetch. */
export const runFiles = {
  candidates: (round: number) => (round === 1 ? "candidates.jsonl" : `candidates.${round}.jsonl`),
  judgements: (round: number) => (round === 1 ? "judgements.jsonl" : `judgements.${round}.jsonl`),
  syncReport: (round: number) => (round === 1 ? "sync-report.json" : `sync-report.${round}.json`),
  scrapeReport: "scrape-report.json",
  ledger: "ledger.jsonl",
  refetchReport: "refetch-report.json",
  categories: "categories.json",
  recheck: "recheck.jsonl",
  recheckJudgements: "recheck-judgements.jsonl",
  recheckReport: "recheck-report.json",
  recheckApplyReport: "recheck-apply-report.json",
  runLog: "run-log.jsonl",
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
 * What happened to each Source Post, appended to ledger.jsonl in the day's run folder and
 * never rewritten, so a same-day re-run that replaces candidates or reports loses nothing.
 *   read       handed to the agent as a candidate
 *   deferred   new in the feed, but past what one run takes
 *   incomplete its text could not be fully expanded, or its permalink could not be read
 *   mirrored   sync created it, or found it already mirrored
 *   skipped    sync accepted the agent's skip, with its reason
 *   rechecked  a re-check found it shown (its text read, or still cut off)
 *   gone       a re-check found it unavailable on Facebook (deleted, or hidden from the account)
 */
export type LedgerEvent =
  | { sourceId: string; event: "read" | "deferred" | "incomplete" | "mirrored" | "rechecked" | "gone" }
  | { sourceId: string; event: "skipped"; skipReason: string };

export function appendLedger(dir: string, events: LedgerEvent[]): void {
  if (events.length === 0) return;
  appendFileSync(path.join(dir, runFiles.ledger), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

/** Ledger events of the kept run folders dated `from` or later, oldest run first */
function ledgerEvents(dataDir: string, from = ""): LedgerEvent[] {
  return datedLedgerEvents(dataDir, from).map(({ event }) => event);
}

function datedLedgerEvents(dataDir: string, from = ""): { date: string; event: LedgerEvent }[] {
  const runsDir = path.join(dataDir, "runs");
  if (!existsSync(runsDir)) return [];
  const events: { date: string; event: LedgerEvent }[] = [];
  for (const date of readdirSync(runsDir).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n) && n >= from).sort()) {
    const file = path.join(runsDir, date, runFiles.ledger);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      try {
        if (line.trim()) events.push({ date, event: JSON.parse(line) as LedgerEvent });
      } catch {
        //* A line cut off by a crash: its Source Post is read again from the feed or a retry
      }
    }
  }
  return events;
}

const lastingSkip = (e: LedgerEvent) => e.event === "skipped" && e.skipReason !== "incomplete";

/**
 * Source Posts the agent decided not to mirror in a kept run (closed, not an offer, other),
 * as accepted by sync. They are not shown to the agent again. `incomplete` is retried.
 */
export function previouslySkipped(dataDir: string): Set<string> {
  return new Set(ledgerEvents(dataDir).filter(lastingSkip).map((e) => e.sourceId));
}

/** How far back an unresolved Source Post is still retried */
export const RETRY_DAYS = 7;

/**
 * Source Posts met in the last RETRY_DAYS days that no sync resolved (mirrored, or skipped for
 * a lasting reason): deferred, incomplete or unreadable, failed, or judged invalidly or not at all. The feed's
 * stop rule can leave them below where it stops, so scrape re-reads them at their permalinks.
 * Least recently attempted first. The caller removes those mirrored meanwhile.
 */
export function unresolvedSourceIds(dataDir: string, now: Date = new Date()): string[] {
  const cutoff = taipeiDate(new Date(now.getTime() - RETRY_DAYS * 24 * 60 * 60 * 1000));
  const resolved = new Set(
    ledgerEvents(dataDir)
      .filter((e) => e.event === "mirrored" || lastingSkip(e))
      .map((e) => e.sourceId),
  );
  //* Each id's position is its latest event: a retry that fails again appends one and moves it
  //* to the back, so a Source Post that never opens cannot hold the front of the queue
  const latest = new Map<string, number>();
  ledgerEvents(dataDir, cutoff).forEach((e, index) => {
    if (e.event === "read" || e.event === "deferred" || e.event === "incomplete") {
      latest.delete(e.sourceId);
      latest.set(e.sourceId, index);
    }
  });
  return [...latest.keys()].filter((id) => !resolved.has(id));
}

/**
 * Source Posts whose latest re-check, on a day before `today`, found them gone, with that day.
 * A re-check that read the text since starts over.
 */
export function previouslyGone(dataDir: string, today: string): Map<string, string> {
  const latest = new Map<string, { date: string; gone: boolean }>();
  for (const { date, event } of datedLedgerEvents(dataDir)) {
    if (event.event === "gone" || event.event === "rechecked") latest.set(event.sourceId, { date, gone: event.event === "gone" });
  }
  return new Map([...latest].filter(([, { date, gone }]) => gone && date < today).map(([id, { date }]) => [id, date]));
}

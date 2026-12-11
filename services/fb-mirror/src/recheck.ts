//* recheck: open the Source Posts the platform says are due and hand their text to the agent.
//* recheck-apply: record the agent's open / closed judgements on the platform.
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import type { MirrorApi } from "./api.ts";
import { pause, type Tab } from "./cdp.ts";
import { AGENT_TEXT_MAX, LoginRequiredError, readPost } from "./facebook.ts";
import { validateRecheckJudgements } from "./judgement.ts";
import { readJson, readJsonl, runFiles, writeJson, writeJsonl } from "./runs.ts";

/** Facebook risk limits (ADR 0015): at most 60 Source Posts a day, 8 to 20 seconds apart */
export const RECHECK_DAILY_LIMIT = 60;
export const RECHECK_PAUSE_MS: [number, number] = [8000, 20_000];

/** One line of recheck.jsonl: what the agent judges */
export interface RecheckRow {
  sourceId: string;
  text: string;
}

interface RecheckReport {
  due: number;
  read: number;
  /** Source Post pages opened today across every recheck run, counted against the daily limit */
  openedToday: number;
  /** Whether recheck-apply has recorded this batch; a new batch waits until it has */
  applied: boolean;
  /** Deleted, or hidden from the signed-in account; recorded as a check while still open */
  unavailable: string[];
  failed: { sourceId: string; error: string }[];
}

function finishBatch(dir: string, report: RecheckReport, rows: RecheckRow[]): void {
  report.read = rows.length;
  //* Nothing for the agent to judge or to record: the batch needs no apply
  report.applied = rows.length === 0 && report.unavailable.length === 0;
  writeJsonl(path.join(dir, runFiles.recheck), rows);
  writeJson(path.join(dir, runFiles.recheckReport), report);
}

/**
 * Reads the Source Posts due for a re-check, within what is left of today's limit: a second
 * run on the same day (the run folder is per day) only opens the remainder, and only once the
 * previous batch is applied.
 */
export async function recheck(
  dir: string,
  { api, openTab, pauseMs = RECHECK_PAUSE_MS }: { api: MirrorApi; openTab: () => Promise<Tab>; pauseMs?: [number, number] },
) {
  const reportFile = path.join(dir, runFiles.recheckReport);
  const previous = existsSync(reportFile) ? readJson<Partial<RecheckReport>>(reportFile) : null;
  if (previous && previous.applied === false) {
    throw new Error("Today's re-check batch is not applied yet: write recheck-judgements.jsonl and run recheck-apply first");
  }
  const openedBefore = previous ? (previous.openedToday ?? RECHECK_DAILY_LIMIT) : 0;
  const allowance = Math.max(0, RECHECK_DAILY_LIMIT - openedBefore);
  //* Today's limit is used up: leave the applied batch's files as they are
  if (allowance === 0) {
    return { dir, limitReached: true, due: 0, read: 0, openedToday: openedBefore, applied: true, unavailable: [], failed: [] };
  }

  const due = await api.listDueForRecheck(allowance);
  const rows: RecheckRow[] = [];
  const report: RecheckReport = { due: due.length, read: 0, openedToday: openedBefore, applied: false, unavailable: [], failed: [] };
  //* A new batch: the previous one's judgements and results belong to it alone
  rmSync(path.join(dir, runFiles.recheckJudgements), { force: true });
  rmSync(path.join(dir, runFiles.recheckApplyReport), { force: true });

  if (due.length > 0) {
    const tab = await openTab();
    try {
      for (const [index, source] of due.entries()) {
        if (index > 0) await pause(...pauseMs);
        report.openedToday++;
        try {
          const read = await readPost(tab, source.sourceId);
          if (!read.available) report.unavailable.push(source.sourceId);
          //* Judging a cut-off text could close a Source Post for good: leave it due for the next run
          else if (read.seeMore) report.failed.push({ sourceId: source.sourceId, error: "text still truncated after expanding" });
          else rows.push({ sourceId: source.sourceId, text: read.text.slice(0, AGENT_TEXT_MAX) });
        } catch (error) {
          if (error instanceof LoginRequiredError) throw error;
          report.failed.push({ sourceId: source.sourceId, error: (error as Error).message });
        }
      }
    } finally {
      await tab.close();
      //* Written even when the run stops early, so the pages already opened still count
      finishBatch(dir, report, rows);
    }
  } else {
    finishBatch(dir, report, rows);
  }
  return { dir, limitReached: false, ...report };
}

export async function applyRecheck(dir: string, { api }: { api: MirrorApi }) {
  const judgementsFile = path.join(dir, runFiles.recheckJudgements);
  if (!existsSync(judgementsFile)) throw new Error(`${judgementsFile} does not exist: write the judgements first`);
  const rows = readJsonl<RecheckRow>(path.join(dir, runFiles.recheck));
  const batch = readJson<RecheckReport>(path.join(dir, runFiles.recheckReport));
  const { unavailable } = batch;
  const { valid, errors } = validateRecheckJudgements(
    readFileSync(judgementsFile, "utf8"),
    rows.map((r) => r.sourceId),
  );

  const result = { closed: [] as string[], open: [] as string[], unavailable, failed: [] as { sourceId: string; error: string }[], invalid: errors };
  const checks = [...valid, ...unavailable.map((sourceId) => ({ sourceId, sourceStatus: "open" as const }))];
  for (const { sourceId, sourceStatus } of checks) {
    try {
      await api.recordCheck(sourceId, sourceStatus);
      if (!unavailable.includes(sourceId)) result[sourceStatus].push(sourceId);
    } catch (error) {
      result.failed.push({ sourceId, error: (error as Error).message });
    }
  }
  writeJson(path.join(dir, runFiles.recheckApplyReport), result);
  //* Failed PATCHes leave their Source Posts due on the platform, so the batch is done either way
  writeJson(path.join(dir, runFiles.recheckReport), { ...batch, applied: true });
  return result;
}

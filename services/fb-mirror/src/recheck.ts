//* recheck: open the Source Posts the platform says are due and hand their text to the agent.
//* recheck-apply: record the agent's open / closed judgements on the platform.
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import type { MirrorApi } from "./api.ts";
import { pause, type Tab } from "./cdp.ts";
import { LoginRequiredError, PERMALINK_PAUSE_MS, readPost } from "./facebook.ts";
import { validateRecheckJudgements } from "./judgement.ts";
import { appendLedger, type LedgerEvent, previouslyGone, readJson, readJsonl, runFiles, taipeiDate, writeJson, writeJsonl } from "./runs.ts";

/** Facebook risk limits (ADR 0015): at most 60 Source Posts a day, 8 to 20 seconds apart */
export const RECHECK_DAILY_LIMIT = 60;

/** One line of recheck.jsonl: what the agent judges */
export interface RecheckRow {
  sourceId: string;
  text: string;
  /**
   * The days Facebook said the Source Post is unavailable (deleted, or hidden from the account),
   * on two re-checks in a row on different days; `text` is then empty. The agent judges whether
   * that is a withdrawn Source Post (ADR 0015: the agent makes every close judgement).
   */
  goneOn?: string[];
}

interface RecheckReport {
  due: number;
  read: number;
  /** Source Post pages opened today across every recheck run, counted against the daily limit */
  openedToday: number;
  /** Whether recheck-apply has recorded this batch; a new batch waits until it has */
  applied: boolean;
  /** Not shown: unavailable on Facebook for the first time in a row, or not provably that post */
  unavailable: string[];
  /** Did not load, or still truncated after expanding */
  failed: { sourceId: string; error: string }[];
}

function finishBatch(dir: string, report: RecheckReport, rows: RecheckRow[]): void {
  report.read = rows.length;
  //* Nothing for the agent to judge or to record: the batch needs no apply
  report.applied = rows.length === 0 && report.unavailable.length === 0 && report.failed.length === 0;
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
  {
    api,
    openTab,
    pauseMs = PERMALINK_PAUSE_MS,
    today = taipeiDate(),
  }: { api: MirrorApi; openTab: () => Promise<Tab>; pauseMs?: [number, number]; today?: string },
) {
  //* The daily limit is counted in the run folder, so only today's folder may be used: another
  //* date's folder would grant another 60
  if (path.basename(dir) !== today) throw new Error(`recheck runs only in today's run folder (${today})`);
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
  //* dir is <data dir>/runs/<today>
  const goneBefore = previouslyGone(path.resolve(dir, "..", ".."), today);
  const events: LedgerEvent[] = [];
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
          const earlier = goneBefore.get(source.sourceId);
          if (!read.available) {
            if (read.gone) events.push({ sourceId: source.sourceId, event: "gone" });
            //* Gone once could be Facebook misbehaving; gone again on a later day goes to the agent
            if (read.gone && earlier) rows.push({ sourceId: source.sourceId, text: "", goneOn: [earlier, today] });
            else report.unavailable.push(source.sourceId);
          }
          else {
            //* Shown, even cut off: the Source Post exists, so a gone streak starts over
            events.push({ sourceId: source.sourceId, event: "rechecked" });
            //* Judging a cut-off text could close a Source Post for good: leave it due for the next run
            if (read.seeMore) report.failed.push({ sourceId: source.sourceId, error: "text still truncated after expanding" });
            else rows.push({ sourceId: source.sourceId, text: read.text });
          }
        } catch (error) {
          if (error instanceof LoginRequiredError) throw error;
          report.failed.push({ sourceId: source.sourceId, error: (error as Error).message });
        }
      }
    } finally {
      await tab.close();
      //* Every page gone at once is the account, not the authors (removed from the group, a
      //* checkpoint): hand over goneOn only when another re-check in the batch was readable
      if (!rows.some((row) => !row.goneOn)) {
        for (const row of rows.splice(0)) report.unavailable.push(row.sourceId);
      }
      appendLedger(dir, events);
      //* Written even when the run stops early, so the pages already opened still count
      finishBatch(dir, report, rows);
    }
  } else {
    finishBatch(dir, report, rows);
  }
  return { dir, limitReached: false, ...report };
}

/**
 * Records the agent's judgements. Source Posts that could not be judged (unavailable, failed to
 * load, still truncated) are recorded as checked and still open: that never closes anything,
 * and moves them behind the other due Source Posts instead of first in line every day.
 */
export async function applyRecheck(dir: string, { api }: { api: MirrorApi }) {
  const rows = readJsonl<RecheckRow>(path.join(dir, runFiles.recheck));
  const judgementsFile = path.join(dir, runFiles.recheckJudgements);
  if (rows.length > 0 && !existsSync(judgementsFile)) throw new Error(`${judgementsFile} does not exist: write the judgements first`);
  const batch = readJson<RecheckReport>(path.join(dir, runFiles.recheckReport));
  const { valid, errors } = validateRecheckJudgements(
    rows.length > 0 ? readFileSync(judgementsFile, "utf8") : "",
    rows.map((r) => r.sourceId),
  );

  const unjudged = [...batch.unavailable, ...batch.failed.map((f) => f.sourceId)];
  const result = {
    closed: [] as string[],
    open: [] as string[],
    unjudged,
    failed: [] as { sourceId: string; error: string }[],
    invalid: errors,
  };
  const checks = [...valid, ...unjudged.map((sourceId) => ({ sourceId, sourceStatus: "open" as const }))];
  for (const { sourceId, sourceStatus } of checks) {
    try {
      await api.recordCheck(sourceId, sourceStatus);
      if (!unjudged.includes(sourceId)) result[sourceStatus].push(sourceId);
    } catch (error) {
      result.failed.push({ sourceId, error: (error as Error).message });
    }
  }
  writeJson(path.join(dir, runFiles.recheckApplyReport), result);
  //* Failed PATCHes leave their Source Posts due on the platform, so the batch is done either way
  writeJson(path.join(dir, runFiles.recheckReport), { ...batch, applied: true });
  return result;
}

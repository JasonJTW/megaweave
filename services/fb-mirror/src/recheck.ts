//* recheck: open the Source Posts the platform says are due and hand their text to the agent.
//* recheck-apply: record the agent's open / closed judgements on the platform.
import { existsSync, readFileSync } from "node:fs";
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
  /** Deleted, or hidden from the signed-in account; recorded as a check while still open */
  unavailable: string[];
  failed: { sourceId: string; error: string }[];
}

export async function recheck(
  dir: string,
  { api, openTab, pauseMs = RECHECK_PAUSE_MS }: { api: MirrorApi; openTab: () => Promise<Tab>; pauseMs?: [number, number] },
) {
  const due = await api.listDueForRecheck(RECHECK_DAILY_LIMIT);
  const rows: RecheckRow[] = [];
  const report: RecheckReport = { due: due.length, read: 0, unavailable: [], failed: [] };

  if (due.length > 0) {
    const tab = await openTab();
    try {
      for (const [index, source] of due.entries()) {
        if (index > 0) await pause(...pauseMs);
        try {
          const read = await readPost(tab, source.sourceId);
          if (!read.available) report.unavailable.push(source.sourceId);
          else rows.push({ sourceId: source.sourceId, text: read.text.slice(0, AGENT_TEXT_MAX) });
        } catch (error) {
          if (error instanceof LoginRequiredError) throw error;
          report.failed.push({ sourceId: source.sourceId, error: (error as Error).message });
        }
      }
    } finally {
      await tab.close();
    }
  }
  report.read = rows.length;
  writeJsonl(path.join(dir, runFiles.recheck), rows);
  writeJson(path.join(dir, runFiles.recheckReport), report);
  return { dir, ...report };
}

export async function applyRecheck(dir: string, { api }: { api: MirrorApi }) {
  const judgementsFile = path.join(dir, runFiles.recheckJudgements);
  if (!existsSync(judgementsFile)) throw new Error(`${judgementsFile} does not exist: write the judgements first`);
  const rows = readJsonl<RecheckRow>(path.join(dir, runFiles.recheck));
  const { unavailable } = readJson<RecheckReport>(path.join(dir, runFiles.recheckReport));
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
  return result;
}

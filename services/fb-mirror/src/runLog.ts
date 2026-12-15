//* run-log.jsonl in a run folder: one line per command run there, appended and never rewritten,
//* so a failed command or a same-day re-run can be reviewed afterwards. The agent's files that a
//* re-run replaces (candidates, judgements) are copied into the line of the command that read
//* or wrote them.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { runFiles } from "./runs.ts";

export interface RunLogEntry {
  /** When the command started (ISO) */
  at: string;
  command: string;
  args: string[];
  durationMs: number;
  ok: boolean;
  /** The JSON summary the command printed */
  summary?: unknown;
  error?: { message: string; stack?: string };
  /** File name → its lines, as they were when the command ended */
  files?: Record<string, unknown[]>;
}

/** The agent's files each command reads or writes, copied into its log line */
function filesOf(command: string, round: number): string[] {
  switch (command) {
    case "scrape":
      return [runFiles.candidates(1)];
    case "refetch":
      return [runFiles.candidates(2)];
    case "sync":
      return [runFiles.judgements(round)];
    case "recheck":
      return [runFiles.recheck];
    case "recheck-apply":
      return [runFiles.recheckJudgements];
    default:
      return [];
  }
}

function snapshot(dir: string, names: string[]): Record<string, unknown[]> | undefined {
  const files: Record<string, unknown[]> = {};
  for (const name of names) {
    const file = path.join(dir, name);
    if (!existsSync(file)) continue;
    //* Line by line: a malformed line (which sync reports as invalid) is kept as its raw text,
    //* and never costs the log the valid lines beside it
    files[name] = readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        try {
          return JSON.parse(line) as unknown;
        } catch {
          return { unparsable: line };
        }
      });
  }
  return Object.keys(files).length > 0 ? files : undefined;
}

/**
 * Runs `command`, appends its log line to `dir`'s run-log.jsonl (also when it fails), and
 * returns its result or rethrows its error.
 */
export async function logged<T>(
  dir: string,
  { command, args, round = 1 }: { command: string; args: string[]; round?: number },
  run: () => Promise<T>,
): Promise<T> {
  const started = Date.now();
  const entry: RunLogEntry = {
    at: new Date(started).toISOString(),
    command,
    args,
    durationMs: 0,
    ok: false,
  };
  try {
    const result = await run();
    Object.assign(entry, { ok: true, summary: result });
    return result;
  } catch (error) {
    const { message, stack } = error as Error;
    entry.error = { message: String(message), stack };
    throw error;
  } finally {
    entry.durationMs = Date.now() - started;
    //* A log that cannot be written never replaces the command's result or its error: after
    //* sync or recheck-apply the platform has changed, and the summary is still printed
    try {
      entry.files = snapshot(dir, filesOf(command, round));
      appendFileSync(path.join(dir, runFiles.runLog), JSON.stringify(entry) + "\n");
    } catch (error) {
      console.error(`run-log.jsonl not written: ${(error as Error).message}`);
    }
  }
}

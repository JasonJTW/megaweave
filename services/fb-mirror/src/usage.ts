//* Tokens the agent's Claude Code session spent on a run, summed from its transcript: one JSONL
//* file per session under <config dir>/projects/<project>/, plus its subagents' files. Each
//* assistant message carries its API usage; a message split into several lines repeats it, so
//* it is counted once per message id.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export interface Tokens {
  input: number;
  cacheCreation: number;
  cacheRead: number;
  output: number;
}

export interface Usage {
  since: string;
  transcripts: string[];
  messages: number;
  byModel: Record<string, Tokens>;
  total: Tokens;
}

const zero = (): Tokens => ({
  input: 0,
  cacheCreation: 0,
  cacheRead: 0,
  output: 0,
});

/** The transcript of session `sessionId` and its subagents' transcripts, in any project */
export function findTranscripts(configDir: string, sessionId: string): string[] {
  const projects = path.join(configDir, "projects");
  if (!existsSync(projects)) return [];
  const files: string[] = [];
  for (const project of readdirSync(projects)) {
    const main = path.join(projects, project, `${sessionId}.jsonl`);
    if (!existsSync(main)) continue;
    files.push(main);
    const subagents = path.join(projects, project, sessionId, "subagents");
    if (existsSync(subagents)) {
      files.push(
        ...readdirSync(subagents)
          .filter((n) => n.endsWith(".jsonl"))
          .sort()
          .map((n) => path.join(subagents, n)),
      );
    }
  }
  return files;
}

interface TranscriptLine {
  type?: string;
  timestamp?: string;
  message?: {
    id?: string;
    model?: string;
    usage?: {
      input_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
      output_tokens?: number;
    };
  };
}

/** Sums the usage of assistant messages at or after `since` in `transcripts` */
export function sumUsage(transcripts: string[], since: Date): Usage {
  const counted = new Set<string>();
  const byModel: Record<string, Tokens> = {};
  const total = zero();
  for (const file of transcripts) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let entry: TranscriptLine;
      try {
        entry = JSON.parse(line) as TranscriptLine;
      } catch {
        continue; //* A line cut off while the session was writing it
      }
      const { message } = entry;
      if (entry.type !== "assistant" || !message?.usage || !message.id) continue;
      if (!entry.timestamp || new Date(entry.timestamp) < since) continue;
      if (counted.has(message.id)) continue;
      counted.add(message.id);
      const model = (byModel[message.model ?? "unknown"] ??= zero());
      const { input_tokens = 0, cache_creation_input_tokens = 0, cache_read_input_tokens = 0, output_tokens = 0 } = message.usage;
      for (const tokens of [model, total]) {
        tokens.input += input_tokens;
        tokens.cacheCreation += cache_creation_input_tokens;
        tokens.cacheRead += cache_read_input_tokens;
        tokens.output += output_tokens;
      }
    }
  }
  return {
    since: since.toISOString(),
    transcripts,
    messages: counted.size,
    byModel,
    total,
  };
}

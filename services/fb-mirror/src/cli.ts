//* node src/cli.ts <command>. Each command prints one JSON summary on stdout; details are in
//* the run folder it names. See README.md for the daily order and the agent's files.
import { parseArgs } from "node:util";
import { MirrorApi } from "./api.ts";
import { Tab } from "./cdp.ts";
import { loadConfig } from "./config.ts";
import { resolveLocation } from "./places.ts";
import { applyRecheck, recheck } from "./recheck.ts";
import { pruneRuns, runDir } from "./runs.ts";
import { refetch, scrape } from "./scrape.ts";
import { sync } from "./sync.ts";

const USAGE = `Usage: node src/cli.ts <command>
  scrape [--max-posts N]   read new Source Posts → candidates.jsonl (default 40)
  sync [--round 1|2]       validate judgements(.2).jsonl and create Mirrored Posts
  refetch                  re-read Source Posts judged "refetch" → candidates.2.jsonl
  recheck                  read Source Posts due for a re-check → recheck.jsonl
  recheck-apply            record recheck-judgements.jsonl on the platform
  prune                    delete run folders older than 30 days
Every command but prune and recheck takes --date YYYY-MM-DD to work in that day's run folder
(default: today in Taipei); recheck counts the daily limit in today's folder, so it takes only today.`;

async function main(argv: string[]): Promise<unknown> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { "max-posts": { type: "string" }, round: { type: "string" }, date: { type: "string" } },
  });
  const command = positionals[0];
  const config = loadConfig();
  const api = new MirrorApi({ baseUrl: config.apiBaseUrl, token: config.apiToken });
  const key = config.googleMapsApiKey;
  if (values.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(values.date)) throw new Error("--date must be YYYY-MM-DD");
  const dir = () => runDir(config.dataDir, values.date);
  const openTab = () => Tab.open(config.cdpPort);

  switch (command) {
    case "scrape": {
      const maxPosts = Number(values["max-posts"] ?? 40);
      if (!Number.isInteger(maxPosts) || maxPosts < 1) throw new Error("--max-posts must be a positive integer");
      return scrape(config.dataDir, dir(), { maxPosts }, { api, openTab });
    }
    case "sync": {
      const round = Number(values.round ?? 1);
      if (round !== 1 && round !== 2) throw new Error("--round must be 1 or 2");
      return { dir: dir(), ...(await sync(dir(), round, { api, resolveLocation: key ? (query) => resolveLocation(query, key) : null })) };
    }
    case "refetch":
      return refetch(dir(), { openTab });
    case "recheck":
      return recheck(dir(), { api, openTab });
    case "recheck-apply":
      return { dir: dir(), ...(await applyRecheck(dir(), { api })) };
    case "prune":
      return { pruned: pruneRuns(config.dataDir) };
    default:
      throw new Error(USAGE);
  }
}

try {
  console.log(JSON.stringify(await main(process.argv.slice(2)), null, 1));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}

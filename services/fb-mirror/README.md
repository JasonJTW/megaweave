# fb-mirror

Mirrors new posts from the 大量交織 Facebook group to megaweaving.net as Mirrored Posts, and
re-checks their Source Posts for Source Closed (see [ADR 0015](../../docs/adr/0015-fb-mirror-ledger-in-mysql-and-agent-judgement.md)
and the 轉載 section of [GLOSSARY.md](../../GLOSSARY.md)).

The script does the deterministic work: reading Facebook through the user's signed-in Chrome,
downloading images, deriving titles, and calling `/api/mirror`. An agent session judges what
needs reading comprehension. The two hand off through JSONL files in a run folder.

## Setup

- Node 22.18 or later (runs the TypeScript directly). Run `pnpm install` once: the script uses
  `zod` to validate its settings and the agent's judgements.
- Chrome signed in to Facebook, started with `--remote-debugging-port=9222`. Each command
  opens its own tab and closes it when done.
- Copy `.env.example` to `.env` and fill it in.

## Daily order

Run from `services/fb-mirror/`. Every command prints a JSON summary; its `dir` is the run folder,
`runs/<YYYY-MM-DD>/` (Taipei date) under `FB_MIRROR_DATA_DIR`. Run folders older than 30 days are
deleted at the start of `scrape`.

1. `node src/cli.ts scrape` reads new Source Posts from the feed into `candidates.jsonl`, at most
   `--max-posts` (40). When more are new, the oldest are taken and the newer ones are read on
   the next run (`deferred` in the summary). On a first run, with nothing seen yet, the newest are
   taken and the older ones are retried at their permalinks on the following days. A same-day
   re-run starts a new batch and clears that day's judgements and sync reports.
2. The agent writes `judgements.jsonl`.
3. `node src/cli.ts sync` creates the Mirrored Posts.
4. If any judgement was `refetch`: `node src/cli.ts refetch`, the agent writes
   `judgements.2.jsonl` for `candidates.2.jsonl`, then `node src/cli.ts sync --round 2`.
5. `node src/cli.ts recheck` reads the Source Posts due for a re-check into `recheck.jsonl`, at
   most 60 a day: a second run that day only opens what is left, and only after the previous
   batch is applied. It always works in today's run folder, where the limit is counted. A
   Source Post that is unavailable, fails to load or is still truncated is
   not handed to the agent, with one exception: a Source Post Facebook says is unavailable
   ("目前無法查看此內容": deleted, or hidden from the account) on two re-checks in a row on
   different days is handed over with `goneOn`, as long as another re-check in the batch was
   readable, so an account that lost access closes nothing (the `gone` and `rechecked` events in
   `ledger.jsonl` keep that history; re-checks come every 2 to 3 days, well inside the 30 days
   a run folder is kept).
6. The agent writes `recheck-judgements.jsonl` (not needed when `recheck.jsonl` is empty).
7. `node src/cli.ts recheck-apply` records the judgements, and records the Source Posts the agent
   could not judge as checked and still open, so they move behind the other due ones.

Every permalink page load is paced 8 to 20 seconds apart (ADR 0015), so 60 re-checks take
about 20 minutes.

8. `node src/cli.ts usage --since <ISO>` sums the tokens the agent's Claude Code session spent
   since the run started, from its transcript (`CLAUDE_CODE_SESSION_ID` under `CLAUDE_CONFIG_DIR`
   or `~/.claude`, with its subagents'; `--transcript FILE` for another one).

Every command appends one line to `run-log.jsonl` in its run folder, also when it fails: when it
started, its arguments, how long it took, its summary or error, and a copy of the agent's file it
read or wrote (`candidates*.jsonl`, `judgements*.jsonl`, `recheck.jsonl`,
`recheck-judgements.jsonl`), which a same-day re-run would otherwise replace. The agent appends
its report to `report.md` there. Both go with the run folder after 30 days.

`sync` and `recheck-apply` are safe to re-run: a Source Post already mirrored is left alone, and
a Source Post is closed only once.

## Files the agent reads

`candidates.jsonl` (and `candidates.2.jsonl`), one Source Post per line, oldest first:

```json
{"sourceId":"1234567890","author":"王小明","text":"贈送 兒童繪本一箱\n約20本，八成新\n板橋車站自取","imageCount":3}
```

`author` is the name on the post (or `null`), shown with the Mirrored Post's link; it is not for
judging. `text` is the whole post as read, never cut: a closing or "still available" line can come last.
`imageCount` is how many images were saved (at most 5). A post whose text still had an expand
link ("查看更多", "顯示更多", "See more") after a permalink re-read never becomes a candidate; it
is listed under `incomplete` in `scrape-report.json`; one whose permalink could not be read
(deleted, hidden, failed to load, or no part of the page provably that post) is listed under
`unreadable`.

`scrape` also re-reads, at their permalinks, up to 10 Source Posts from the last 7 days that no
sync resolved: deferred, incomplete, unreadable, failed, or judged invalidly or not at all. The feed's stop
rule can leave them below where it stops. The least recently tried go first, so one that never
loads cannot hold the others back. They are listed under `retried` in `scrape-report.json`.
What happened to each Source Post is appended to `ledger.jsonl` in the run folder, which is
never rewritten, so a same-day re-run forgets nothing.

`categories.json` lists the platform's categories (`id`, `name_en`, `description`).

`recheck.jsonl`, one re-checked Source Post per line:

```json
{"sourceId":"1234567890","text":"【已結案】贈送 兒童繪本一箱\n..."}
```

A line with `goneOn` has empty `text`: Facebook said the Source Post is unavailable on those two
days, with no re-check reading it in between.

```json
{"sourceId":"1234567891","text":"","goneOn":["2026-12-14","2026-12-16"]}
```

## Files the agent writes

`judgements.jsonl` (and `judgements.2.jsonl`): exactly one line per candidate.

| `decision` | Other fields | When |
| --- | --- | --- |
| `mirror` | `type`: `share` or `wish`; `categoryId`: an `id` from `categories.json`; `conditionLevel`: 1 (new) to 5 (for parts); `locationQuery`: a place to search for, or `null` | The Source Post offers or asks for items and is not Source Closed |
| `skip` | `skipReason`: `closed`, `incomplete`, `not_offer` or `other` | Source Closed, still incomplete, or not an offer or a request |
| `refetch` | none | The text reads as cut off (ends mid-sentence, mentions more photos than `imageCount`). Round 1 only |

```json
{"sourceId":"1234567890","decision":"mirror","type":"share","categoryId":8,"conditionLevel":2,"locationQuery":"板橋車站"}
{"sourceId":"1234567891","decision":"skip","skipReason":"closed"}
```

`recheck-judgements.jsonl`: one line per line of `recheck.jsonl`.

```json
{"sourceId":"1234567890","sourceStatus":"closed"}
```

`closed` means the whole Source Post is given away or withdrawn; when only some of its items
are gone it is `open`.

Unknown fields, ids that are not candidates, and missing or duplicate lines are reported under
`invalid` in the command's summary; those Source Posts are left for the next run. Only what `sync`
accepted counts later: `refetch` re-reads the ids in `sync-report.json`, and a Source Post skipped
as `closed`, `not_offer` or `other` is not shown again while its run folder is kept. Titles and
content are never taken from the agent: `sync` derives them from `text` (the first line as the
title, the whole text as the content, both truncated). The Source Post's link and author are not
added to the content: the platform keeps them in `post_sources` and shows them on the post.

## Tests

```sh
pnpm install         # zod, plus typescript and playwright-core for the checks
pnpm test            # node --test; the browser/extract.js tests use the installed Chrome and skip without one
pnpm run type-check
```

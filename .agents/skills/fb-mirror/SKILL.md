---
name: fb-mirror
description: Mirror today's new posts from the 大量交織 Facebook group to the platform and re-check mirrored ones for Source Closed (the daily scheduled run, or by hand).
disable-model-invocation: true
---

# fb-mirror

One daily run of the Facebook mirror (ADR 0015, vocabulary in the 轉載 section of `GLOSSARY.md`). The script in `services/fb-mirror/` does every deterministic step; you are the **judge** in between: you read what it scraped and decide, post by post, what it may publish. Each judgement becomes a public post under MegaBot's name, or closes one, so judge from the text as written and skip when in doubt.

`services/fb-mirror/README.md` is the contract: the commands, the files you read and write, and the exact judgement fields. Read it before the first judgement of a run.

## Steps

Run every command from `services/fb-mirror/`. Each prints a JSON summary; keep them for the report. Each also appends a line to the run folder's `run-log.jsonl` (its arguments, duration, summary or error, and a copy of the candidates or judgements it read or wrote), so a run can be reviewed later. Stop and report on any command that fails: a login error means Chrome on port 9222 has to be signed in to Facebook again, which only the user can do.

0. Note the start time: `date -u +%Y-%m-%dT%H:%M:%SZ`.
1. `node src/cli.ts scrape`. Done when its summary is printed.
2. Judge every line of `candidates.jsonl` into `judgements.jsonl` (rules below). Done when the file has exactly one valid line per candidate.
3. `node src/cli.ts sync`. Done when `invalid` in its summary is empty; otherwise fix those lines and run `sync` again.
4. If any judgement was `refetch`: `node src/cli.ts refetch`, judge `candidates.2.jsonl` into `judgements.2.jsonl`, then `node src/cli.ts sync --round 2`.
5. `node src/cli.ts recheck`. It paces page loads 8 to 20 seconds apart and can take about 20 minutes: run it in the background and wait for it to exit.
6. Judge every line of `recheck.jsonl` into `recheck-judgements.jsonl` (skip this when the file is empty).
7. `node src/cli.ts recheck-apply`.
8. `node src/cli.ts usage --since <start time>`: the tokens this session spent on the run. Also run it when a step failed and the run stops there.
9. Write the report (below), and append it to `report.md` in the run folder under a heading with the start time, so a same-day re-run keeps both.

## Judging a candidate

- `mirror` only a post that gives items away for free (`share`) or asks for items (`wish`), and that is still open.
- `skip` with `closed` when the text says it is gone: 已送出, 已結案, 已有人預定, 暫定全取, 徵到了, a status line at the top saying so, or an author's note that every item is taken. A post whose items are partly taken is still open.
- `skip` with `not_offer` for anything that is not a free gift or a request: a swap (#換物, 以物易物), a sale, a rental, an event, an announcement, a question.
- `skip` with `other` for a post with nothing to act on: no item described and no place given (a bare "路過看到 自行判斷" with only photos), or a deadline already past ("限今日取走" on a post days old).
- `refetch` (round 1 only) when the text reads cut off: it stops mid-sentence, or it lists more photos than `imageCount`. In round 2 the same signs mean `skip` with `incomplete`.
- **Category**: the `categories.json` entry whose description names the main item. A mixed lot goes to the category of most of its items; 4 (Others) only when none fits.
- **Condition**: 1 new or unopened, 2 like new, 3 used and fine (the default when the text says nothing), 4 well used or "不保證能用", 5 for parts or broken.
- **locationQuery**: the most specific place the text gives (an MRT station, a landmark, a district with its city), written as a place Google Maps can find. `null` when the text gives none.

## Judging a re-check

`closed` only when the whole Source Post is given away or withdrawn, by the same signs as above. Text that says some items are gone, or says nothing new, is `open`.

A line with `goneOn` (and empty `text`) is a Source Post Facebook showed as unavailable on two re-checks on different days: its author deleted it or hid it from the group. That is withdrawn: `closed`. The script hands these over only when another re-check in the same batch was readable, so a signed-out or removed account cannot close posts; if every re-check in a batch is unavailable, report that as something for the user to check.

## Report

The run's final message, in Traditional Chinese, short enough to read on a phone:

- counts: mirrored, skipped (by reason), refetched, failed, re-checked, closed (of which withdrawn: `goneOn` lines);
- how long the run took (start time to now) and its tokens from `usage` (`total`: input, cache creation, cache read, output);
- every post that failed or had an invalid line, with its id and the error;
- every `warnings` line from `sync` (places not found);
- the run folder, where `run-log.jsonl` and `report.md` are;
- anything that needs the user: a login, a command that kept failing, an unusual count (no new posts at all, or most posts skipped).

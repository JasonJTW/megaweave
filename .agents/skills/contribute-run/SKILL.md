---
name: contribute-run
description: Start an Agent run by hand and say how many issues it resolves, e.g. /contribute-run 5 (default 3).
disable-model-invocation: true
---

# Contribute run

The Agent run the schedule starts (`contribute` skill, `RUN.md`), started by a person, for **N** issues: the number they typed, 3 without one. It needs T3 Code, whose PR watches carry it past the first round; elsewhere, say so and stop.

## 1. One run at a time

Two runs under one GitHub login resume each other's claims. Look for another contribute run with `t3_thread_list` (`titleContains: "contribute"`, statuses `running`, `queued`, `starting` and `waiting`, ignoring this thread). A title only makes a thread a candidate: `t3_thread_read` it to see whether it is carrying out a run or a PR wake. When one is, give its link and stop.

## 2. The clone

`RUN.md` moves its clone onto `origin/main`, so the clone is never a checkout someone works in:

- This checkout, when its HEAD is detached and `git status --porcelain` prints nothing.
- Otherwise `<main checkout>-worktrees/run`, the main checkout being the first line of `git worktree list`. Reuse it, or create it: `git fetch origin && git worktree add --detach <path> origin/main`, then `pnpm run setup:worktree` in it.

Start every command of the run, and of its later wakes, with `cd <clone> &&`.

## 3. Run

Run `bash .agents/skills/contribute/scripts/prepare.sh` in the clone; on exit 3, print its reason and stop. Then read the clone's `.agents/skills/contribute/RUN.md` and follow it from step 1, with one change: step 2 runs `A next --limit <left> --exclude <worked>`.

- **Worked**: every issue `A next` has returned since the person's latest `/contribute-run` message, whatever became of it. Earlier runs in this thread do not count. Leave `--exclude` out while it is empty.
- **Left**: N minus the number of worked issues.

So each issue gets one attempt per run by hand; a blocked claim stays claimed for a later run. End every turn with the line `Run by hand: N <n>, worked #<n> #<n>`, which the wakes read back.

## 4. Rounds

A round takes at most three issues (ADR 0013). When a round is shipped, and at the end of each wake, run `A next` again while left is above 0: shipping, parking and merging all change the free slots.

- It returns items: that is the next round.
- It returns none with `reason` `capacity`, and this thread watches an open PR: end the turn; that PR's next wake tries again.
- Otherwise nothing will wake this run: stop, and say how many of the N were worked on and why no more (`reason`, `openPrs`, and claims without a PR).

When left is 0, or the run stopped, list each worked issue with its PR and state. PRs still open keep their watches.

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

Run `bash .agents/skills/contribute/scripts/prepare.sh` in the clone; on exit 3, print its reason and stop. Then read the clone's `.agents/skills/contribute/RUN.md` and follow it from step 1, with one change: step 2 runs `A next --limit <left>`, where **left** is N minus the distinct issues this thread has already worked on (`resume` and `work` items).

## 4. Rounds

A round takes at most three issues (ADR 0013). After each round, and on each wake that says a PR merged, go by the last `reason` while left is above 0:

- `limit`: start the next round now.
- `capacity`: the next round starts on the wake that says one of the open PRs merged. Say so and end the turn.
- `no-eligible-issue`: stop, saying how many of the N were done and that no other issue is eligible.

The run is done when left is 0 and every PR it opened has merged or is parked at a Decision point. Then list each issue with its PR and result.

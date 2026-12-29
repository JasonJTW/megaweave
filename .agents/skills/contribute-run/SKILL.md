---
name: contribute-run
description: Start an Agent run by hand and say how many issues it resolves, e.g. /contribute-run 5 (default 3).
disable-model-invocation: true
---

# Contribute run

The Agent run the schedule starts (`contribute` skill, `RUN.md`), started by a person, for **N** issues: the number they typed, 3 without one. It needs T3 Code, whose PR watches carry it past the first round; elsewhere, say so and stop.

## 1. The thread

Runs under one GitHub login resume each other's claims, so all of them, wakes included, take turns in one thread (ADR 0012), titled exactly "Megaweave contribute". Find it before anything else:

1. `list_scheduled_tasks`: when a "Megaweave contribute" task, enabled or paused, has a `boundThreadId`, that is the thread. When an enabled one is bound to none, it opens a new thread per run: ask the person to pause it, and stop.
2. Otherwise `t3_thread_list` with `allProjects: true` and `titleContains: "contribute"`, all pages: the thread with exactly that title.
3. Otherwise this thread: rename it to that title (`t3_thread_update`), so the next run by hand finds it, then list again. When two threads now have the title, two people's commands crossed: the one created first is the thread, and the other gets its old title back.

When it is another thread, give its link, ask them to type `/contribute-run <n>` there, and stop. When it is this one, any other thread in that list that is carrying out a contribute run now (`t3_thread_read`), or still watches an open `agent/` PR, can touch the same claims: name it, ask the person to let it finish or unwatch its PRs, and stop.

Then check its permission mode: `t3_thread_configure` with no arguments shows `runtimeMode`. On `full-access`, stop and ask the person to pick the mode in SETUP.md check 16 from T3 Code's mode menu and type the command again: a run reads issue text others wrote, so it never has full access (ADR 0012).

## 2. The clone

`RUN.md` moves its clone onto `origin/main`, so the clone is never a checkout someone works in:

- This checkout, when its HEAD is detached and `git status --porcelain` prints nothing.
- Otherwise `<main checkout>-worktrees/run`, the main checkout being the first line of `git worktree list`. Reuse it, or create it: `git fetch origin && git worktree add --detach <path> origin/main`, then `pnpm run setup:worktree` in it.

Start every command of the run, and of its later wakes, with `cd <clone> &&`. When a wake finds the recorded clone gone, create it again the same way.

## 3. Run

Run `bash .agents/skills/contribute/scripts/prepare.sh` in the clone; when it fails, print its reason and stop. Then read the clone's `.agents/skills/contribute/RUN.md` and follow it from step 1, with one change: step 2 runs `A next --limit <left> --exclude <worked>`.

- **Worked**: every issue this run's own `A next --limit` calls have returned, whatever became of it. Other runs in this thread, before or in between, do not count. Leave `--exclude` out while it is empty.
- **Left**: N minus the number of worked issues.

So each issue gets one attempt per run by hand; a blocked claim stays claimed for a later run. End every turn of the run, wakes included, with its **state line**: `Run by hand: N <n>, clone <path>, worked #<n> #<n>`, plus `, finished` once left is 0 or the run stopped. Every wake reads the latest one back before it touches a checkout (`RUN.md`, Wake).

One run by hand at a time: when the thread's latest state line is not finished, a new `/contribute-run <n>` extends that run. Add the new number to its N and keep its worked issues.

## 4. Rounds

A round takes at most three issues (ADR 0013). When a round is shipped, and at the end of each wake that passed `RUN.md` steps 0 and 1, run `A next` again while left is above 0: shipping, parking and merging all change the free slots.

- It returns items: that is the next round.
- It returns none with `reason` `capacity`, and this thread watches an open PR: end the turn; that PR's next wake tries again.
- Otherwise nothing will wake this run: stop, and say how many of the N were worked on and why no more (`reason`, `openPrs`, and claims without a PR).

When left is 0, or the run stopped, list each worked issue with its PR and state. PRs still open keep their watches.

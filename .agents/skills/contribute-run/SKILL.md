---
name: contribute-run
description: Start an Agent run by hand and say how many issues it resolves, e.g. /contribute-run 5 (default 3).
disable-model-invocation: true
---

# Contribute run

The Agent run the schedule starts, started by a person, for **n** issues: the number they typed, 3 without one. It runs in their contribute thread in T3 Code.

1. **Thread**: `list_scheduled_tasks` shows the "Megaweave contribute" tasks, and `t3_thread_configure` with no arguments shows this thread's id. When a task's `boundThreadId` is another thread, give its link, ask them to type the command there, and stop. When no task is bound to a thread, ask them to run `/contribute` first, which sets one up, and stop. When an enabled task is bound to none, it opens a thread of its own on each run: ask them to pause it, and stop.
2. **Prepare**: run `git fetch -q origin main && bash <(git show origin/main:.agents/skills/contribute/scripts/prepare.sh)`. When it fails, print its reason and stop. Read `.agents/skills/contribute/RUN.md` under the path it prints as `clone:`, and do its step 1.
3. **Queue**: run `A queue <n>` (`A` as RUN.md defines it). It fills their queue up to n waiting issues: those already claimed do not count, so typing the command again after a round started adds more. Print `queued`, and `dropped` with its reasons. When `queued` has fewer than n, say that no more issues are eligible.
4. Follow RUN.md from step 2, with `A next --queue` for its `A next`: unfinished claims resume first, and new ones come from the queue alone, even an empty one. Its step 5 works the queue off, across PR wakes.

---
name: contribute-run
description: Start an Agent run by hand and say how many issues it resolves, e.g. /contribute-run 5 (default 3).
disable-model-invocation: true
---

# Contribute run

The Agent run the schedule starts, started by a person, for **n** issues: the number they typed, 3 without one. It runs in their contribute thread in T3 Code.

1. **Thread**: `list_scheduled_tasks` shows the "Megaweave contribute" tasks, and `t3_thread_configure` with no arguments shows this thread's id. When a task's `boundThreadId` is another thread, give its link, ask them to type the command there, and stop. When no task is bound to a thread, ask them to run `/contribute` first, which sets one up, and stop. When an enabled task is bound to none, it opens a thread of its own on each run: ask them to pause it, and stop.
2. **Prepare**: run `git fetch -q --no-write-fetch-head origin +refs/heads/main:refs/remotes/origin/main && script="$(git show refs/remotes/origin/main:.agents/skills/contribute/scripts/prepare.sh)" && bash -c "$script"`. When it fails, print its reason and stop. Read `.agents/skills/contribute/RUN.md` under the path it prints as `clone:`; do its **Schedule prompts** (step 0) and step 1.
3. **Run**: follow RUN.md from step 2, with `A next --count <n>`. All n are claimed at once and worked in parallel, unfinished claims first, whatever PRs are open. When it returns fewer than n, say how many it returned.

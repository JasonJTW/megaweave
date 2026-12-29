---
name: contribute
description: Set up this machine to run scheduled contributor agents on this repo, including T3 Code and the contributor's review credential (setup), or carry out one scheduled Agent run (run).
disable-model-invocation: true
---

# Contribute

A contributor lends their Claude Code or Codex subscription, run in T3 Code, to resolve this repo's issues unattended. The rules are `docs/agents/contributing.md` (decisions: ADR 0007, 0008, 0009); this skill carries them out.

Pick the mode from the prompt:

- **run**: the prompt says it is a scheduled contribute run, or it is a T3 Code PR-watch wake ("Update on pull request …", "… was merged …") about a PR on an `agent/` branch. The checkout this file is in may be older than `main`: run `git fetch -q origin main && bash <(git show origin/main:.agents/skills/contribute/scripts/prepare.sh)` unless you just did, then read `.agents/skills/contribute/RUN.md` under the path it prints as `clone:` and follow it.
- **setup**: anything else, typically a person typing `/contribute` or `$contribute` in a fresh clone (in a terminal, then again in T3 Code), or asking to turn the schedule on or off. Read [SETUP.md](SETUP.md) and follow it with them. On a machine without the clone, [BOOTSTRAP.md](BOOTSTRAP.md) clones it first.

To resolve a chosen number of issues now, a person types `/contribute-run <n>` (Codex: `$contribute-run <n>`).

Files:

| Path | What it does |
| --- | --- |
| [IMPLEMENTER.md](IMPLEMENTER.md) | What each implementer subagent of a run does in its worktree (RUN.md, step 3) |
| `scripts/agent.mjs` | `next` (the claims a run works on: resumes, releasing claims whose PR merged, capacity, pick (`agent:priority` from the maintainer first), claim with the race check), `next --queue` (the same without new picks outside the queue), `queue <n>` (fill your queue: issues reserved for your coming rounds), `dequeue` (claim from the queue into free slots), `show <n>` (an issue or PR with collaborator comments only), `release <n> <label>` (Decision points) |
| `scripts/worktree.sh` | `<branch>`: create or reuse a claim's worktree beside the clone and install its dependencies; `prune`: remove worktrees whose PR merged |
| `scripts/prepare.sh` | Step 0 of every run and wake: put the orchestrator's worktree (`<clone>-worktrees/orchestrator`) on the latest `origin/main` and print its path, install dependencies when lockfiles changed (installing pnpm first where needed), Docker, E2E reset when the schema changed, prune merged worktrees (`--e2e`: only the reset check) |
| `scripts/*.test.mjs` | `node --test .agents/skills/contribute/scripts/*.test.mjs` (CI runs them) |

#!/bin/bash
# First step of every contribute run and PR-watch wake (RUN.md step 0). The agent runs it
# itself in the contributor's T3 Code contribute thread:
#
#   bash .agents/skills/contribute/scripts/prepare.sh          # start of a run or wake
#   bash .agents/skills/contribute/scripts/prepare.sh --e2e    # after switching branches or editing server/db/
#
# Exit 0: the clone is on the latest origin/main (detached), dependencies and the E2E
# database match it, Docker is up, and worktrees of merged claims are gone. Exit 3: skip
# this run (the reason is printed).
#
# Runs on origin/main so the skill, scripts and hooks that drive the run are always the
# ones on main, never a stale copy left on the last agent/ branch. T3 runs the thread's
# turns one at a time, so no lock is needed here.
set -uo pipefail

repo="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$repo" || exit 1
state="$(git rev-parse --git-common-dir)"
note() { echo "[prepare] $*"; }
skip() { note "$*; skipping this run"; exit 3; }

# The E2E MySQL is built from schema.sql only when its volume is created: reset it whenever
# the checked-out schema differs from the one it was last built from.
e2e_schema() {
  local schema
  schema="$(git hash-object server/db/schema.sql)"
  [ "$(cat "$state/contribute-e2e-schema" 2>/dev/null)" = "$schema" ] && return 0
  note "schema.sql differs from the E2E database; resetting it"
  make e2e-reset >/dev/null || return 1
  echo "$schema" >"$state/contribute-e2e-schema"
}

if [ "${1:-}" = --e2e ]; then
  e2e_schema
  exit
fi

if [ "${CONTRIBUTE_PREPARE_STAGE:-1}" = 1 ]; then
  # A run cut off mid-way leaves uncommitted work on its agent/ branch: stash it under the
  # branch name, and the resumed run pops it. Uncommitted work anywhere else is a human's.
  branch="$(git branch --show-current)"
  if [ -n "$(git status --porcelain)" ]; then
    case "$branch" in
      agent/*)
        git stash push --include-untracked -m "contribute-wip $branch" >/dev/null || exit 1
        note "stashed interrupted work on $branch"
        ;;
      *) skip "uncommitted changes on ${branch:-a detached HEAD} (not an agent branch); keep manual work in another clone" ;;
    esac
  fi
  git fetch origin --prune --quiet || skip "git fetch failed"
  git switch --quiet --detach origin/main || exit 1
  note "on origin/main $(git rev-parse --short HEAD)"
  # Continue with main's copy of this script, which may be newer than the one running.
  CONTRIBUTE_PREPARE_STAGE=2 exec bash "$repo/.agents/skills/contribute/scripts/prepare.sh"
fi

git submodule update --init --quiet || exit 1

# Dependencies follow main's lockfiles; a stale node_modules fails typecheck in the hooks.
deps="$(cat pnpm-lock.yaml client/pnpm-lock.yaml server/pnpm-lock.yaml | git hash-object --stdin)"
# Clones set up before the switch from npm have no pnpm, and the hooks need it on PATH too.
command -v pnpm >/dev/null || { note "installing pnpm"; npm install --global --silent pnpm@12; } || exit 1
# The stamp exists only while node_modules is a finished install of its lockfiles: a failed
# or cut-off one is retried. (`contribute-deps` is the name from the npm days; the new one
# makes every clone clean out npm's packages once.)
# In this checkout's own git dir: each worktree has its own node_modules.
stamp="$(git rev-parse --git-dir)/contribute-pnpm-deps"
if [ "$(cat "$stamp" 2>/dev/null)" != "$deps" ]; then
  note "installing dependencies: running pnpm install --frozen-lockfile"
  rm -f "$stamp"
  { bash scripts/drop-npm-modules.sh . client server && pnpm install --frozen-lockfile --silent && pnpm -C client install --frozen-lockfile --silent && pnpm -C server install --frozen-lockfile --silent; } || exit 1
  echo "$deps" >"$stamp"
fi

sh scripts/ensure-docker.sh || skip "Docker is not running"

e2e_schema || exit 1

# Worktrees of claims whose PR merged (worktree.sh); a cut-off run's worktree stays.
bash .agents/skills/contribute/scripts/worktree.sh prune || exit 1

note "ready"

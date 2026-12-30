#!/bin/bash
# First step of every contribute run and PR-watch wake (RUN.md step 0). The agent runs it
# itself in the contributor's T3 Code contribute thread:
#
#   git fetch -q --no-write-fetch-head origin +refs/heads/main:refs/remotes/origin/main && script="$(git show refs/remotes/origin/main:.agents/skills/contribute/scripts/prepare.sh)" && bash -c "$script"
#                                                                # start of a run or wake
#   bash .agents/skills/contribute/scripts/prepare.sh --e2e    # after switching branches or editing server/db/
#
# The run works from the orchestrator's own worktree, `<main checkout>-worktrees/orchestrator`
# (created here), detached on the latest origin/main. The checkout this is called from is only
# read, so a person can work in it. The last line printed is `clone: <path>`: every later
# command and file of the run is taken from there.
#
# Exit 0: that worktree is on origin/main, dependencies and the E2E database match it, Docker
# is up, and worktrees of merged claims are gone. Exit 3: skip this run (the reason is printed).
#
# It is started from origin/main's copy, not the checkout's: that one may sit on a branch with
# an older script, which switched the checkout itself.
#
# Runs on origin/main so the skill, scripts and hooks that drive the run are always the
# ones on main, never a stale copy. T3 runs the thread's turns one at a time, so no lock is
# needed here.
set -uo pipefail

repo="$(git rev-parse --show-toplevel)" # the current directory's, so main's copy can be piped in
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

main="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
# A link could lead to a folder that also holds people's checkouts (worktree.sh refuses it too).
[ ! -L "$main-worktrees" ] || skip "$main-worktrees is a link; runs need a folder of their own there, so remove the link"
clone="$main-worktrees/orchestrator"

if [ "${CONTRIBUTE_PREPARE_ON_MAIN:-}" != 1 ]; then
  # Only the refs a run needs: moving a person's tracking branch behind their back would let
  # their `push --force-with-lease` overwrite commits they never saw.
  git fetch --prune --quiet --no-write-fetch-head origin \
    "+refs/heads/main:refs/remotes/origin/main" "+refs/heads/agent/*:refs/remotes/origin/agent/*" || skip "git fetch failed"
  if [ -e "$clone/.git" ]; then
    # Only ever change, or run a script from, a worktree of this very repository.
    [ "$(git -C "$clone" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" = "$(git rev-parse --path-format=absolute --git-common-dir)" ] ||
      skip "$clone is another repository; the orchestrator's worktree goes there, so move it elsewhere"
    # Nor from a checkout that a symlink here leads to.
    [ "$(git -C "$clone" rev-parse --show-toplevel)" = "$clone" ] ||
      skip "$clone leads to another checkout; the orchestrator's worktree goes there, so remove the link"
    # Agents only read here. A branch means a person took it over; stray edits go to the stash.
    [ -z "$(git -C "$clone" branch --show-current)" ] || skip "$clone is on a branch; it belongs to the orchestrator, so move that work elsewhere"
    # Switching away would leave these commits on no branch: a person decides what they are.
    git -C "$clone" merge-base --is-ancestor HEAD refs/remotes/origin/main ||
      skip "$clone has commits that are not on main ($(git -C "$clone" rev-parse --short HEAD)); put them on a branch or run: git -C '$clone' switch --detach refs/remotes/origin/main"
    if [ -n "$(git -C "$clone" status --porcelain --untracked-files=all)" ]; then
      git -C "$clone" stash push --include-untracked -m "contribute-orchestrator" >/dev/null || exit 1
      note "stashed stray changes in $clone"
    fi
    git -C "$clone" switch --quiet --detach refs/remotes/origin/main || exit 1
  else
    # Drop only this path's registration when its folder was deleted. Never `git worktree
    # prune`: it also drops a person's worktree whose disk is not mounted now.
    [ -e "$clone" ] || git worktree remove --force "$clone" 2>/dev/null
    git worktree add --quiet --detach "$clone" refs/remotes/origin/main || exit 1
    note "created $clone"
  fi
  # Continue with main's copy of this script, which may be newer than the one running.
  cd "$clone" || exit 1
  CONTRIBUTE_PREPARE_ON_MAIN=1 exec bash "$clone/.agents/skills/contribute/scripts/prepare.sh"
fi

note "on origin/main $(git rev-parse --short HEAD)"
git submodule update --init --quiet || exit 1

# Dependencies follow main's lockfiles; a stale node_modules fails typecheck in the hooks.
deps="$(git ls-files -s -- pnpm-lock.yaml '*/pnpm-lock.yaml' | git hash-object --stdin)"
# Clones set up before the switch from npm have no pnpm, and the hooks need it on PATH too.
command -v pnpm >/dev/null || { note "installing pnpm"; npm install --global --silent pnpm@12; } || exit 1
# The stamp exists only while node_modules is a finished install of its lockfiles: a failed
# or cut-off one is retried. It is in this worktree's own git dir, as worktree.sh's are.
stamp="$(git rev-parse --git-dir)/contribute-deps"
if [ "$(cat "$stamp" 2>/dev/null)" != "$deps" ]; then
  note "installing dependencies"
  rm -f "$stamp"
  bash scripts/setup-worktree.sh >/dev/null || exit 1
  echo "$deps" >"$stamp"
fi

sh scripts/ensure-docker.sh || skip "Docker is not running"

e2e_schema || exit 1

# Worktrees of claims whose PR merged (worktree.sh); a cut-off run's worktree stays.
bash .agents/skills/contribute/scripts/worktree.sh prune || exit 1

note "ready"
echo "clone: $repo"

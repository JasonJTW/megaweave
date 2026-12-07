#!/bin/bash
# One git worktree per claim, so a run's implementer subagents work in parallel without
# sharing a checkout (RUN.md, ADR 0013). The clone itself stays detached on origin/main.
#
#   bash .agents/skills/contribute/scripts/worktree.sh <branch>   # create or reuse; prints its path
#   bash .agents/skills/contribute/scripts/worktree.sh prune      # remove worktrees whose PR merged
#
# Worktrees live next to the clone, in `<clone>-worktrees/<issue>-<slug>`: inside the clone,
# tools that walk the tree (Jest, ESLint, tsc) would pick up every other worktree's files.
# A worktree outlives a run cut off by quota: the next run reuses it, uncommitted work and all.
# Each one gets its own node_modules and, being a linked worktree, its own test database
# (server/src/testUtils/db/connection.ts).
set -euo pipefail

repo="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$repo"
main="$(git worktree list --porcelain | awk 'NR == 1 { print $2 }')"
base="$main-worktrees"
note() { echo "[worktree] $*" >&2; }

# Path of the worktree that has refs/heads/<branch> checked out, if any.
worktree_of() {
  git worktree list --porcelain | awk -v ref="refs/heads/$1" '
    /^worktree / { path = substr($0, 10) }
    $0 == "branch " ref { print path }'
}

if [ "${1:-}" = prune ]; then
  git worktree prune
  git worktree list --porcelain | awk -v base="$base/" '
    /^worktree / { path = substr($0, 10) }
    /^branch refs\/heads\// && index(path, base) == 1 { print path "\t" substr($0, 19) }' |
    while IFS=$'\t' read -r path branch; do
      # Done when the PR merged: everything is on origin/main and its branch is gone.
      [ -z "$(git -C "$path" status --porcelain)" ] || continue
      git merge-base --is-ancestor "$branch" origin/main || continue
      git rev-parse --verify --quiet "refs/remotes/origin/$branch" >/dev/null && continue
      git worktree remove "$path"
      git branch -D "$branch" >/dev/null
      note "removed $path ($branch merged)"
    done
  exit 0
fi

branch="${1:?usage: worktree.sh <branch> | prune}"
case "$branch" in
  agent/*/*) ;;
  *) echo "worktree.sh: not an agent branch: $branch" >&2; exit 2 ;;
esac

path="$(worktree_of "$branch")"
if [ -z "$path" ]; then
  path="$base/${branch##*/}"
  mkdir -p "$base"
  if git rev-parse --verify --quiet "refs/heads/$branch" >/dev/null; then
    git worktree add --quiet "$path" "$branch"
  elif git rev-parse --verify --quiet "refs/remotes/origin/$branch" >/dev/null; then
    git worktree add --quiet --track -b "$branch" "$path" "origin/$branch"
  else
    git worktree add --quiet --no-track -b "$branch" "$path" origin/main
  fi
  note "created $path"
fi

cd "$path"
git submodule update --init --quiet
# Env links, certificates and node_modules; again whenever the branch's lockfiles change.
deps="$(cat package-lock.json client/package-lock.json server/package-lock.json | git hash-object --stdin)"
stamp="$(git rev-parse --git-dir)/contribute-deps"
if [ "$(cat "$stamp" 2>/dev/null)" != "$deps" ]; then
  note "installing dependencies in $path"
  bash scripts/setup-worktree.sh >&2
  echo "$deps" >"$stamp"
fi

echo "$path"

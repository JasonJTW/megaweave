#!/bin/bash
# One git worktree per claim, so a run's implementer subagents work in parallel without
# sharing a checkout (RUN.md, ADR 0013). The clone itself stays detached on origin/main.
#
#   bash .agents/skills/contribute/scripts/worktree.sh <branch>   # create or reuse; prints its path
#   bash .agents/skills/contribute/scripts/worktree.sh prune      # remove agent/ worktrees whose PR merged
#
# Worktrees live next to the clone, in `<clone>-worktrees/<issue>-<slug>`: inside the clone,
# tools that walk the tree (Jest, ESLint, tsc) would pick up every other worktree's files.
# A worktree outlives a run cut off by quota: the next run reuses it, uncommitted work and all.
# Each one gets its own node_modules and, being a linked worktree, its own test database
# (server/src/testUtils/db/connection.ts).
set -euo pipefail

repo="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$repo"
main="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
base="$main-worktrees"
note() { echo "[worktree] $*" >&2; }

# Whether <path> is the worktree this script makes for <branch>: registered at that path, and
# either gone from disk or really that worktree, not something a person put in its place.
is_claim() {
  [ "$1" = "$base/${2##*/}" ] && [ ! -L "$1" ] || return 1
  [ -e "$1" ] || return 0
  [ "$(git -C "$1" rev-parse --path-format=absolute --show-toplevel --git-common-dir --symbolic-full-name HEAD 2>/dev/null)" = \
    "$(printf '%s\n' "$1" "$(git rev-parse --path-format=absolute --git-common-dir)" "refs/heads/$2")" ]
}

# A link could lead to a folder that also holds people's checkouts.
[ ! -L "$base" ] || { echo "worktree.sh: $base is a link; claims need a folder of their own there, so remove the link" >&2; exit 2; }

# Path of the worktree that has refs/heads/<branch> checked out, if any.
worktree_of() {
  git worktree list --porcelain | awk -v ref="refs/heads/$1" '
    /^worktree / { path = substr($0, 10) }
    $0 == "branch " ref { print path }'
}

if [ "${1:-}" = prune ]; then
  git worktree list --porcelain | awk '
    /^worktree / { path = substr($0, 10) }
    /^branch refs\/heads\/agent\// { print path "\t" substr($0, 19) }' |
    while IFS=$'\t' read -r path branch; do
      is_claim "$path" "$branch" || continue
      # Done when the PR merged: everything is on origin/main and its branch is gone.
      if [ -e "$path" ]; then # a deleted folder has nothing unsaved; an unreadable one might
        unsaved="$(git -C "$path" status --porcelain --untracked-files=all)" && [ -z "$unsaved" ] || continue
      fi
      git merge-base --is-ancestor "refs/heads/$branch" refs/remotes/origin/main || continue
      git rev-parse --verify --quiet "refs/remotes/origin/$branch" >/dev/null && continue
      # --force: git refuses to remove a worktree with an initialized submodule (ECPay's),
      # and the checks above already showed nothing in it is unsaved.
      git worktree remove --force "$path"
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
if [ -n "$path" ] && ! is_claim "$path" "$branch"; then
  echo "worktree.sh: $branch is checked out in $path, which is not its claim worktree and may be a person's; free the branch or the path first" >&2
  exit 2
fi
if [ -z "$path" ] || [ ! -e "$path" ]; then
  path="$base/${branch##*/}"
  mkdir -p "$base"
  # Drop only this path's registration when its folder was deleted (prepare.sh: why not prune).
  [ -e "$path" ] || git worktree remove --force "$path" 2>/dev/null || true
  if git rev-parse --verify --quiet "refs/heads/$branch" >/dev/null; then
    git worktree add --quiet "$path" "$branch"
  elif git rev-parse --verify --quiet "refs/remotes/origin/$branch" >/dev/null; then
    git worktree add --quiet --track -b "$branch" "$path" "refs/remotes/origin/$branch"
  else
    git worktree add --quiet --no-track -b "$branch" "$path" refs/remotes/origin/main
  fi
  note "created $path"
fi

# A run before ADR 0013 worked in the clone itself, and prepare.sh stashed its unfinished
# work there as `contribute-wip <branch>`: move it into the worktree.
stash="$(git stash list --format='%gd%x09%gs' | awk -F '\t' -v want="contribute-wip $branch" '
  { sub(/^On [^:]*: /, "", $2) } $2 == want { print $1; exit }')"
if [ -n "$stash" ]; then
  sha="$(git rev-parse "$stash")"
  git -C "$path" stash apply --quiet "$sha" >&2
  # Other sessions share the stash stack: drop the entry by its commit, wherever it is now.
  ref="$(git stash list --format='%gd %H' | awk -v sha="$sha" '$2 == sha { print $1; exit }')"
  [ -n "$ref" ] && git stash drop --quiet "$ref"
  note "restored the stashed work of $branch into $path"
fi

cd "$path"
git submodule update --init --quiet
# A branch from before the switch to pnpm has no lockfile to install from yet.
if [ ! -f pnpm-lock.yaml ]; then
  note "$branch predates pnpm: merge origin/main into it, then run this again to install"
  echo "$path"
  exit 0
fi
# Env links, certificates and node_modules; again whenever the branch's lockfiles change.
deps="$(cat pnpm-lock.yaml client/pnpm-lock.yaml server/pnpm-lock.yaml | git hash-object --stdin)"
stamp="$(git rev-parse --git-dir)/contribute-deps"
if [ "$(cat "$stamp" 2>/dev/null)" != "$deps" ]; then
  note "installing dependencies in $path"
  rm -f "$stamp" # a failed or cut-off install is retried
  bash scripts/setup-worktree.sh >&2
  echo "$deps" >"$stamp"
fi

echo "$path"

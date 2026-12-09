#!/usr/bin/env bash
# Runs a command (the Playwright suite, or a change to the stack's containers) while
# holding the E2E lock, waiting for any other run to finish first. Every worktree shares
# one E2E stack (fixed ports, one database): a second run's seed wipes the first run's
# data mid-test, another worktree's `make e2e-up` recreates MySQL (its mounts point at
# that worktree) under a running suite, and two runs at once double the CPU load. The
# lock lives in the git common dir, which all worktrees of this clone share.
# Tests: scripts/e2e-lock.test.mjs
set -euo pipefail

common_dir=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || echo "${TMPDIR:-/tmp}")
lock="$common_dir/megaweave-e2e.lock"

# A command started under the lock (the pre-push hook holds it across `make e2e-up` and
# `make e2e`) runs straight away instead of waiting for its own holder
if [[ ${E2E_LOCK_HELD:-} == "$common_dir" ]]; then
  exec "$@"
fi

waited=""
until mkdir "$lock" 2>/dev/null; do
  holder=$(cat "$lock/pid" 2>/dev/null || true)
  # A run that was killed (kill -9, closed terminal) leaves its lock behind
  if [[ -n $holder ]] && ! kill -0 "$holder" 2>/dev/null; then
    [[ $(cat "$lock/pid" 2>/dev/null || true) == "$holder" ]] && rm -rf "$lock"
    continue
  fi
  if [[ -z $waited ]]; then
    echo "⏳ Waiting for the E2E run in $(cat "$lock/dir" 2>/dev/null || echo 'another worktree') (pid ${holder:-?}) to finish..."
    waited=1
  fi
  sleep 3
done
echo $$ > "$lock/pid"
pwd > "$lock/dir"
trap 'rm -rf "$lock"' EXIT

E2E_LOCK_HELD=$common_dir "$@"

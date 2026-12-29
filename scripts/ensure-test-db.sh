#!/bin/sh
# Makes sure the MySQL that `pnpm run test:db` connects to is up before `make test` (and so the
# pre-commit hook) runs the DB tests: the in-memory mysql-test from docker-compose.dev.yml on
# 127.0.0.1:3308. Only that service starts. The compose file's fixed project name makes every
# worktree share one container, so a plain `up` from a branch that changed the service would
# recreate it, cutting off the DB tests another worktree is running. `--no-recreate` reuses
# whatever container exists.
# CI points TEST_DB_HOST / TEST_DB_PORT at its own MySQL service; when either is set, this does
# nothing.
[ -n "${TEST_DB_HOST:-}${TEST_DB_PORT:-}" ] && exit 0
root="$(cd "$(dirname "$0")/.." && pwd)"
sh "$root/scripts/ensure-docker.sh" || exit 1
exec docker compose -f "$root/docker-compose.dev.yml" up -d --wait --no-recreate mysql-test

#!/usr/bin/env bash
# Remove node_modules folders that npm installed, before a pnpm install. pnpm would keep
# npm's packages in them (as `.ignored_*` or in place), where they waste disk and hide
# undeclared dependencies. `.package-lock.json` is npm's own marker; pnpm never writes it.
#
#   bash scripts/drop-npm-modules.sh <package dir>...   # prints each folder it removes
#
# Pass only the packages the caller installs next.
set -euo pipefail

cd "$(dirname "$0")/.."
for dir in "$@"; do
  [ -f "$dir/node_modules/.package-lock.json" ] || continue
  rm -rf "$dir/node_modules"
  echo "Removed $dir/node_modules (installed by npm)"
done

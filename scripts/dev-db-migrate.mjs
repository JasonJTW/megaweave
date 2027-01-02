#!/usr/bin/env node
// Brings the dev MySQL (docker-compose.dev.yml) to this checkout's latest migration and keeps
// its data. Run by `make dev-services` once the container is healthy:
//
//   node scripts/dev-db-migrate.mjs
//
// - No applied migration on record (a new volume, or one older than this script): compares the
//   schema with server/db/schema.sql. Equal: records every migration as applied, without running
//   it. Different: nobody knows which migrations ran, so it changes nothing and prints the
//   difference and `make dev-db-reset`. That is a warning, not a failure: a checkout older than
//   such a database must still start.
// - Otherwise applies the pending files in version order with the deploy's scripts/dbmate.sh, but
//   without --strict: every worktree shares this database, so another branch's newer migration
//   may already be in it. Versions this checkout has no file for are ignored.
// Exit 1 only when dbmate or the comparison fails.

import { pathToFileURL } from "node:url";
import { MIGRATIONS, baseline, dbmateCommand, readStatus } from "./baseline-db.mjs";

// server/db/isolated-marker.sql adds it to local databases only, so schema.sql lacks it
const MARKER_TABLE = "isolated_environment";
const RETRY = "If another worktree ran `make dev-services` at the same time, run it again.";
const RESET = "`make dev-db-reset` rebuilds the dev database from server/db/schema.sql; it deletes all dev data.";

/** The dev MySQL as docker-compose.dev.yml defines it; root, because migrations create triggers. */
export const DEV_DB = {
  host: "127.0.0.1",
  port: "3306",
  user: "root",
  password: "megaweave-root",
  database: "megaweave_dev",
  network: "container:megaweave-mysql-dev",
};

/** Migrates `target` to the files in `dir`. Returns { ok, message }; throws when Docker or dbmate cannot run. */
export function migrateDevDb(target = DEV_DB, dir = MIGRATIONS) {
  const { applied, pending } = readStatus(target, dir);
  if (applied === 0) {
    const { equal, diff } = baseline(target, { dir, ignoreTables: [MARKER_TABLE] });
    if (equal) return { ok: true, message: "Dev database matches schema.sql; recorded every migration as applied." };
    return {
      ok: true,
      message: [
        "WARNING: the dev database has no migration history and its schema differs from this checkout's",
        "server/db/schema.sql, so no migration was applied and the server may fail on a missing column.",
        "Difference (- dev database, + schema.sql):",
        diff,
        RESET,
      ].join("\n"),
    };
  }
  if (pending.length === 0) return { ok: true, message: "Dev database is up to date; no pending migration." };

  const res = dbmateCommand(target, ["migrate"], dir);
  if (res.status === 0) return { ok: true, message: `Applied to the dev database:\n${pending.join("\n")}` };
  return {
    ok: false,
    message: [
      "ERROR: a migration failed on the dev database:",
      `${res.stdout}${res.stderr}`.trim(),
      RETRY,
      "If the database already has the change (say, its migration file was renamed), record the version: INSERT INTO schema_migrations (version) VALUES ('<14 digits>').",
      RESET,
    ].join("\n"),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { ok, message } = migrateDevDb();
    console.log(message);
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    console.error(`ERROR: ${error.message}\n${RETRY}`);
    process.exitCode = 1;
  }
}

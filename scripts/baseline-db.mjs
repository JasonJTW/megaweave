#!/usr/bin/env node
// One-time baseline (ADR 0009): records every file in server/db/migrations/ as applied in
// dbmate's `schema_migrations` without running it, so the deploy only runs migrations added
// later.
//
//   DB_HOST=... DB_PORT=... DB_USER=... DB_PASSWORD=... DB_DATABASE=... \
//     node scripts/baseline-db.mjs
//
// Refuses (exit 1, nothing written) when dbmate already reports an applied migration, when a
// file is not a dbmate migration, or when scripts/check-prod-schema.mjs finds that the
// target's schema differs from server/db/schema.sql. Only then does it let dbmate apply one
// stand-in migration, which creates the table and records every version in one transaction.
// The user needs SELECT/SHOW VIEW/TRIGGER (for the check) plus CREATE and INSERT on the
// database (for the table). Connection env as scripts/check-prod-schema.mjs.

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DBMATE_IMAGE, checkMigrationFiles, run } from "./check-db-migrations.mjs";
import { checkProdSchema, clientContainer, targetFromEnv } from "./check-prod-schema.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
export const MIGRATIONS = join(REPO, "server/db/migrations");

/** Runs scripts/dbmate.sh <args> against the target with the migrations in `dir`. */
export function dbmateCommand(target, args, dir = MIGRATIONS) {
  const { args: dockerArgs, env } = clientContainer(target, {
    image: DBMATE_IMAGE,
    entrypoint: "sh",
    volumes: [`${join(REPO, "scripts")}:/scripts:ro`, `${dir}:/migrations:ro`],
    env: {
      DB_HOST: target.host,
      DB_PORT: String(target.port),
      DB_USER: target.user,
      DB_PASSWORD: target.password,
      DB_DATABASE: target.database,
    },
  });
  return run("docker", [...dockerArgs, "/scripts/dbmate.sh", ...args], { env, allowFail: true });
}

/** The `Applied: N` count from `dbmate status`, or null when the output has none. */
export function appliedCount(statusOutput) {
  const match = /^Applied: (\d+)$/m.exec(statusOutput);
  return match ? Number(match[1]) : null;
}

/**
 * Records `names` as applied without running them, all or none: after an interrupted baseline
 * the next run would execute the unrecorded files on a schema that already has them. dbmate runs
 * a migration and records its version in one transaction, so a stand-in for the first file
 * records the others. Returns the dbmate result.
 */
export function recordBaseline(target, names) {
  const dir = mkdtempSync(join(tmpdir(), "dbmate-baseline-"));
  try {
    const [first, ...others] = names;
    const versions = others.map((name) => `('${/^\d+/.exec(name)[0]}')`).join(", ");
    const insert = versions && `INSERT INTO schema_migrations (version) VALUES ${versions};\n`;
    writeFileSync(join(dir, first), `-- migrate:up\n${insert}-- migrate:down\n`);
    return dbmateCommand(target, ["migrate", "--strict"], dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `dbmate status` of the files in `dir`: { applied, pending, output }. Never writes; throws when it fails. */
export function readStatus(target, dir = MIGRATIONS) {
  const res = dbmateCommand(target, ["status"], dir);
  const applied = appliedCount(res.stdout);
  if (res.status !== 0 || applied === null) throw new Error(`dbmate status failed:\n${res.stderr.trim()}`);
  const pending = [...res.stdout.matchAll(/^\[ \] (.+)$/gm)].map((match) => match[1]);
  return { applied, pending, output: res.stdout };
}

/**
 * Records every file in `dir` as applied when the target's schema equals schema.sql (leaving
 * `ignoreTables` of the target out). Returns { equal, diff, output }, `output` being the final
 * `dbmate status`; when they differ nothing is written. Throws when a file is not a dbmate migration, one is already applied, or dbmate fails.
 */
export function baseline(target, { dir = MIGRATIONS, ignoreTables = [] } = {}) {
  const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  const invalid = checkMigrationFiles({ added: [], existing: names });
  if (names.length === 0 || invalid.length > 0) {
    throw new Error(`${dir} has no valid dbmate migrations:\n${invalid.join("\n")}`);
  }
  const { applied, output } = readStatus(target, dir);
  if (applied > 0) throw new Error(`dbmate already reports ${applied} applied migration(s); the baseline runs once.\n${output}`);

  const result = checkProdSchema(target, { ignoreTables });
  if (!result.equal) return result;
  const recorded = recordBaseline(target, names);
  if (recorded.status !== 0) throw new Error(`baseline failed:\n${recorded.stderr.trim()}`);
  const after = readStatus(target, dir);
  if (after.applied !== names.length) {
    throw new Error(`dbmate status does not list every migration as applied after the baseline.\n${after.output}`);
  }
  return { ...result, output: after.output };
}

function main() {
  const target = targetFromEnv();
  const { equal, diff, output } = baseline(target);
  if (!equal) {
    console.error(`ERROR: the schema differs from server/db/schema.sql; nothing recorded. Diff (- target, + schema.sql):\n${diff}`);
    return 1;
  }
  process.stdout.write(output);
  console.log("Schema matches server/db/schema.sql; recorded every migration as applied, without running it.");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}

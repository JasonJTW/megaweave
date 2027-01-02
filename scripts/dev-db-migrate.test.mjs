// Integration test of scripts/dev-db-migrate.mjs against a throwaway mysql:8.0 initialised like the
// dev database. Needs Docker, so it runs only with DB_SCRIPTS_IT=1 (CI: db-migrations.yml):
//
//   DB_SCRIPTS_IT=1 node --test scripts/dev-db-migrate.test.mjs
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appliedCount, dbmateCommand, recordBaseline } from "./baseline-db.mjs";
import { DEV_DB, migrateDevDb } from "./dev-db-migrate.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const skip = process.env.DB_SCRIPTS_IT === "1" ? false : "set DB_SCRIPTS_IT=1 to run (needs Docker)";

describe("DEV_DB", () => {
  it("names the container, database and root password of docker-compose.dev.yml", () => {
    const compose = readFileSync(join(ROOT, "docker-compose.dev.yml"), "utf8");
    assert.match(compose, new RegExp(`container_name: ${DEV_DB.network.replace("container:", "")}\n`));
    assert.match(compose, new RegExp(`MYSQL_DATABASE: ${DEV_DB.database}\n`));
    assert.match(compose, new RegExp(`MYSQL_ROOT_PASSWORD: ${DEV_DB.password}\n`));
  });
});

describe("migrateDevDb", { skip }, () => {
  let container;
  let migrations;
  let target;

  const docker = (args) => spawnSync("docker", args, { encoding: "utf8" });
  const mysql = (statement) =>
    docker(["exec", "-e", `MYSQL_PWD=${DEV_DB.password}`, container, "mysql", "-uroot", "-N", "-B", DEV_DB.database, "-e", statement]);
  const sql = (statement) => {
    const res = mysql(statement);
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };
  const count = (from) => Number(sql(`SELECT COUNT(*) FROM ${from}`));
  const tableExists = (name) =>
    count(`information_schema.TABLES WHERE TABLE_SCHEMA='${DEV_DB.database}' AND TABLE_NAME='${name}'`) === 1;
  const recorded = () => sql("SELECT version FROM schema_migrations ORDER BY version").split("\n");
  const write = (name, body) => writeFileSync(join(migrations, name), `-- migrate:up\n${body}\n-- migrate:down\n`);
  const remove = (name) => rmSync(join(migrations, name));
  const migrate = () => migrateDevDb(target, migrations);

  before(() => {
    migrations = mkdtempSync(join(tmpdir(), "dev-db-migrate-test-"));
    cpSync(join(ROOT, "server/db/migrations"), migrations, { recursive: true });
    // The init files docker-compose.dev.yml mounts on a new volume
    const init = ["schema.sql", "reference-data.sql", "isolated-marker.sql"].flatMap((file, i) => [
      "-v", `${join(ROOT, "server/db", file)}:/docker-entrypoint-initdb.d/0${i + 1}-${file}:ro`,
    ]);
    const res = docker([
      "run", "-d", "--rm", "-e", `MYSQL_ROOT_PASSWORD=${DEV_DB.password}`, "-e", `MYSQL_DATABASE=${DEV_DB.database}`,
      ...init, "mysql:8.0", "--default-time-zone=+00:00", "--max_allowed_packet=64M",
    ]);
    assert.equal(res.status, 0, res.stderr);
    container = res.stdout.trim();
    target = { ...DEV_DB, network: `container:${container}` };
    let ready = false;
    for (let i = 0; i < 90 && !ready; i++) {
      ready = docker(["exec", "-e", `MYSQL_PWD=${DEV_DB.password}`, container, "mysqladmin", "ping", "-h", "127.0.0.1", "-uroot", "--silent"]).status === 0;
      if (!ready) spawnSync("sleep", ["2"]);
    }
    assert.ok(ready, "MySQL did not become ready");
  });

  after(() => {
    if (container) docker(["rm", "-f", "-v", container]);
    if (migrations) rmSync(migrations, { recursive: true, force: true });
  });

  // Each test starts from a database without a history
  beforeEach(() => sql("DROP TABLE IF EXISTS schema_migrations"));
  const baselined = () => {
    const { ok, message } = migrate();
    assert.match(message, /recorded every migration as applied/);
    assert.equal(ok, true);
  };

  it("leaves a database without schema_migrations unchanged when its schema differs, and names the reset", () => {
    sql("CREATE TABLE patched_by_hand (id int PRIMARY KEY)");
    const { ok, message } = migrate();
    assert.equal(ok, true, message);
    assert.match(message, /make dev-db-reset/);
    assert.match(message, /patched_by_hand/);
    assert.ok(!tableExists("schema_migrations"));
    assert.ok(tableExists("patched_by_hand"));
    sql("DROP TABLE patched_by_hand");
  });

  it("baselines a database built from schema.sql, so nothing is pending and a second run applies nothing", () => {
    const first = migrate();
    assert.equal(first.ok, true, first.message);
    const status = dbmateCommand(target, ["status"], migrations).stdout;
    assert.match(status, /^Pending: 0$/m);
    assert.ok(appliedCount(status) > 0);
    const versions = recorded();
    const second = migrate();
    assert.equal(second.ok, true, second.message);
    assert.match(second.message, /up to date/);
    assert.deepEqual(recorded(), versions);
  });

  it("records no version when the baseline fails halfway, so the next run does it again", () => {
    const names = readdirSync(migrations).sort();
    assert.ok(names.length > 1);
    // The repeated version fails on the primary key
    assert.notEqual(recordBaseline(target, [...names, names.at(-1)]).status, 0);
    assert.equal(count("schema_migrations"), 0);
    baselined();
    assert.equal(recorded().length, names.length);
  });

  it("applies exactly the missing migration and keeps existing rows, whichever checkout runs it", () => {
    baselined();
    sql("CREATE TABLE dev_rows (id int PRIMARY KEY); INSERT INTO dev_rows VALUES (1), (2)");
    const before = recorded();
    write("29990102000000_add_dev_rows_label.sql", "ALTER TABLE dev_rows ADD COLUMN label varchar(10) NOT NULL DEFAULT 'x';");
    const { ok, message } = migrate();
    assert.equal(ok, true, message);
    assert.match(message, /29990102000000_add_dev_rows_label\.sql/);
    assert.deepEqual(recorded(), [...before, "29990102000000"]);
    assert.equal(count("dev_rows WHERE label = 'x'"), 2);

    // A checkout older than the database
    remove("29990102000000_add_dev_rows_label.sql");
    const older = migrate();
    assert.equal(older.ok, true, older.message);
    assert.deepEqual(recorded(), [...before, "29990102000000"]);

    // A migration older than the one another worktree's branch already applied
    write("29990101000000_add_dev_tags.sql", "CREATE TABLE dev_tags (id int PRIMARY KEY);");
    const outOfOrder = migrate();
    assert.equal(outOfOrder.ok, true, outOfOrder.message);
    assert.ok(tableExists("dev_tags"));

    remove("29990101000000_add_dev_tags.sql");
    sql("DROP TABLE dev_rows, dev_tags");
  });

  it("fails with MySQL's error when a migration fails, without recording it", () => {
    baselined();
    write("29990103000000_broken.sql", "INSERT INTO no_such_table VALUES (1);");
    const { ok, message } = migrate();
    assert.equal(ok, false);
    assert.match(message, /no_such_table/);
    assert.match(message, /make dev-db-reset/);
    assert.ok(!recorded().includes("29990103000000"));
    remove("29990103000000_broken.sql");
  });
});

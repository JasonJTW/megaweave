# Deployment

Pushes to `main` trigger [`.github/workflows/megaweaving-cicd.yaml`](../.github/workflows/megaweaving-cicd.yaml):

1. Path filters detect whether `server/**` or `client/**` changed.
2. Changed apps are built and pushed to GHCR.
3. The production host pulls the new images and restarts the affected containers.
4. Container health is verified before the job succeeds.

The backend deploy also backs up the database and applies new migrations first when `AUTO_MIGRATE` is on; see [Database migrations](#database-migrations-adr-0009).

Third-party actions are pinned to commit SHAs and every job declares explicit `GITHUB_TOKEN` permissions.

## Secrets

The deploy secrets (`CLIENT_ENV_PRODUCTION`, `WORKBENCH_ENV_PRODUCTION`, `REDIS_PASSWORD`, `SENTRY_AUTH_TOKEN`) are secrets of the `production` environment, not of the repository. The environment's deployment branches are limited to `main`, and only the jobs that need them (`build-frontend`, `deploy-server`, `deploy-client`) name it, so a workflow pushed on any other branch, a contributor agent's included, cannot read them. On a personal-account repository only the owner can change environment secrets; collaborators can set repository secrets (the review credentials, `docs/agents/review-workflows.md`).

Set or rotate one with `gh secret set <NAME> --env production`. Never add a production secret at repository level.

Production runs from [`docker-compose.yml`](../docker-compose.yml): three Redis instances, `backend-api`, `backend-worker`, and `frontend`. API and worker share one image and differ only by `APP_ROLE`.

```bash
make up      # start the production stack
make logs    # tail everything; also logs-api / logs-worker / logs-frontend
make down
```

## Logs

The API, the worker and the frontend log to the host's systemd journal, so their logs outlive the container that a deploy replaces. The maintainer's homelab copies the journal from there and keeps it for 90 days (ADR 0019).

```bash
journalctl CONTAINER_NAME=megaweave-backend-api --since "2 days ago"   # across deploys
journalctl CONTAINER_NAME=megaweave-backend-worker -p err              # stderr only
```

The API writes one JSON line for a request that fails and for each sign-in (`server/src/utils/requestLog.ts`). When a user reports an error, ask for the reference on their screen (問題代碼) and look it up:

```bash
journalctl CONTAINER_NAME=megaweave-backend-api -o cat | grep '"requestId":"K7F3Q2"'
```

A sign-in that fails before it reaches the API (Google's button did not load, for example) is reported by the browser as `signin.problem`. `problem: in_app_browser` says that someone clicked Google's button inside another app. In LINE the page then sends them to the phone's own browser. In the others, Facebook for example, it is only an attempt: the log can't tie it to an `auth.succeeded` line, so compare the client and the time (`"client":"iOS / LINE"`, `"provider":"google"`).

In Grafana: `{service="megaweave-backend-api"} |= "K7F3Q2"`. These lines never hold tokens, email addresses, query strings or what the user typed; a path segment that could be a secret reads `:value`.

A few refusals leave no line: visitors who are not signed in (`UNAUTHENTICATED`), every rate-limited request after the first in its window, and the ECPay and Lalamove callbacks, which answer in their provider's own format.

`/etc/systemd/journald.conf.d/megaweave.conf` on the host keeps the journal persistent, caps it at 500 MB and raises the rate limit, which all containers share. Set it on a new host before the first deploy.

### Errors

In production the console of the API and the worker writes JSON, one line per call (`server/src/utils/errorLog.ts`), so a line break in a value that a visitor sent cannot forge a line. An error has level `error` and a fingerprint. Error tracking runs on these lines in Loki, not on Sentry, which only the web client uses (ADR 0021).

- `fingerprint` is the same each time the same thing goes wrong: it is made from the event, the message without its ids and values, and the place in our code. The first occurrence of a new one alerts.
- `where` is that place. Renaming a function or moving a file therefore gives an old error a new fingerprint.
- `console.warn` lines have a fingerprint too, but do not alert. A job that will be retried is a warning; `QUEUE_JOB_FAILED` means that its attempts are used up.

```bash
{service=~"megaweave-backend-.*", level="error"} | json | fingerprint="7ebdb66de1f4"
```

Write no names, phone numbers, addresses or positions to the log: these lines leave the host. An object given to the console is reduced to the names of its fields; put the values that matter into the message, or into the context of `reportFailure`.

## Metrics

The API and the worker each serve numbers for Prometheus (`server/src/utils/metrics.ts`) on a port that Compose publishes on the host's loopback only: 9464 and 9465. Caddy does not know these ports. On a new host, let the homelab reach them over Tailscale:

```bash
sudo tailscale serve --bg --tcp 9464 tcp://localhost:9464
sudo tailscale serve --bg --tcp 9465 tcp://localhost:9465
```

`GET /ready` answers 503 when the API can't reach the database or one of the Redis servers, and the log names which. `GET /health` only says that the process runs.

## Email

- **Inbound**: ImprovMX forwards every `*@megaweaving.net` address (a catch-all, plus named aliases such as `contact` and `support`) to the maintainer's inbox. It is configured in the ImprovMX dashboard, not in any repository. Use an `@megaweaving.net` address wherever a config asks for a contact email (`VAPID_SUBJECT`, third-party sign-ups).
- **Outbound**: transactional mail goes through Resend from `notification.megaweaving.net` (sender set in `server/src/queue/jobs/email.tsx`). That subdomain only sends; mail to it reaches no one.
- **DNS**: the MX and Resend verification records are set by hand at the DNS provider; the Terraform in Megaweaving-infra does not manage them.

## Database migrations (ADR 0009)

The backend deploy can apply new files in `server/db/migrations/` before it starts the new containers. It is **off** until the repository variable `AUTO_MIGRATE` is `true`; until then every deploy prints a "Migrations skipped" notice and migrations are applied by hand, as before.

When it is on, the `Back up and migrate the database` step of the backend deploy runs [`scripts/deploy-migrate.sh`](../scripts/deploy-migrate.sh) on the production host, before `docker compose up`:

1. It runs `dbmate status` and refuses (the deploy fails, the running containers keep the old version) when no migration is applied, i.e. `schema_migrations` is missing or empty because the baseline below was not done. Without this guard dbmate would create the table and run every file.
2. With no pending migration it does nothing else.
3. Otherwise it backs up the database ([`scripts/backup-db.sh`](../scripts/backup-db.sh)) and runs `dbmate migrate --strict`, which applies the pending files in version order. A file that fails is not recorded, no later file runs, and the deploy stops before `docker compose up`. `--strict` also refuses a pending file whose version is older than the newest applied one (the CI check catches that before merge).

[dbmate](https://github.com/amacneil/dbmate) records each applied file's version (the 14 leading digits of its name) in `schema_migrations`; a recorded version never runs again. Migrations run in the `dbmate` service of `docker-compose.yml` and the backup in `db-tools` (the `mysql:8.0` client); both use `server/.env.production`, the backend's `extra_hosts` and network, so they reach the database exactly as the backend does and the credentials stay inside the containers. [`scripts/dbmate.sh`](../scripts/dbmate.sh) builds dbmate's `DATABASE_URL` from `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_DATABASE`; `MIGRATION_DB_USER` and `MIGRATION_DB_PASSWORD` override the user, for the backup too (see [Database accounts](#database-accounts)). The dbmate image is pinned by digest (`DBMATE_IMAGE` in `scripts/check-db-migrations.mjs`, the same in `docker-compose.yml`).

Backups are `mysqldump --single-transaction --routines --triggers` (a consistent InnoDB snapshot without table locks), gzipped to `~/megaweave-backups/megaweave-<UTC time>.sql.gz` on the host, newest 5 kept. The script refuses to start with less than 2 GB free (or twice the last backup), and refuses a directory inside the repo checkout. `BACKUP_DIR`, `BACKUP_KEEP` and `BACKUP_MIN_FREE_MB` override the defaults. When the repository variable `BACKUP_S3_URI` (e.g. `s3://bucket/megaweave-db`) is set, each backup is also uploaded with `aws s3 cp --sse AES256`; that needs the aws CLI on the host and credentials allowed to `s3:PutObject` there (an instance role is best), and a failed upload fails the backup. After the move to RDS only `scripts/backup-db.sh` changes (to an RDS snapshot).

### Database accounts

The application account should only read and write rows, so migrations and their backup use an account of their own. Its credentials are in `~/megaweave/server/.env.migration` on the host (mode 0600, `MIGRATION_DB_USER` and `MIGRATION_DB_PASSWORD`). The deploy copies the file beside `.env.production`, and only the `dbmate` and `db-tools` services load it. Never put these two variables in `.env.production`: the API and the worker load that file, and would hold the rights this split takes away from them. Without the file, migrations run as `DB_USER`.

```sql
-- The range covers Docker's default networks. SHOW_ROUTINE is for mysqldump --routines.
CREATE USER 'megaweave_migrate'@'172.16.0.0/255.240.0.0' IDENTIFIED BY '<password>';
GRANT ALL PRIVILEGES ON `<db>`.* TO 'megaweave_migrate'@'172.16.0.0/255.240.0.0';
GRANT SHOW_ROUTINE ON *.* TO 'megaweave_migrate'@'172.16.0.0/255.240.0.0';
-- With the binary log on, only this setting lets an account without SUPER create a trigger
SET PERSIST log_bin_trust_function_creators = ON;
```

Triggers run as the account that created them (`DEFINER`), and MySQL checks that account's rights each time one fires: it must exist and hold `TRIGGER` on the table, plus the rights the trigger body uses. Otherwise every write that fires the trigger fails. So before you drop, rename or **reduce the rights of** an account, list the triggers it owns:

```sql
SELECT trigger_name, event_object_table, definer FROM information_schema.triggers WHERE trigger_schema = '<db>';
```

If it owns any, keep the account and its name, and leave it `TRIGGER` on the database besides `SELECT, INSERT, UPDATE, DELETE`. Afterwards, make a write that fires each trigger.

### Turning on automatic migrations

Run these once, from an up-to-date `main` checkout, in order. Steps 1 and 2 run on your machine (Docker and Node 22) through an SSH tunnel to the production host.

**0. Find the database.** On the host, `grep -E '^DB_(HOST|PORT|DATABASE)=' ~/megaweave/server/.env.production` shows where the backend connects (names below: `<db>` for `DB_DATABASE`, `<port>` for `DB_PORT`). When `DB_HOST` is `host.docker.internal`, the database listens on the host itself, so the tunnel target is `127.0.0.1:<port>`; otherwise use `DB_HOST:<port>`. `docker ps` shows the MySQL container (`<mysql-container>` below).

**1. Read-only schema check.** Create a user that can only read the schema, as root inside the MySQL container:

```sql
CREATE USER 'schema_check'@'%' IDENTIFIED BY '<random password>';
GRANT SELECT, SHOW VIEW, TRIGGER ON `<db>`.* TO 'schema_check'@'%';
GRANT SHOW_ROUTINE ON *.* TO 'schema_check'@'%';
```

`TRIGGER` is needed to read the trigger definitions (without it they are missing from the dump and the check fails); MySQL has no read-only trigger privilege, so drop the user when you are done. Then:

```bash
ssh -N -L 13306:127.0.0.1:<port> <user>@<production host>   # in another terminal
read -rs DB_PASSWORD && export DB_PASSWORD                  # schema_check's password, not echoed
DB_HOST=host.docker.internal DB_PORT=13306 DB_USER=schema_check DB_DATABASE=<db> \
  node scripts/check-prod-schema.mjs
```

It dumps the production schema with `mysqldump --no-data --single-transaction --skip-lock-tables` (reads only, one consistent snapshot, no locks), builds `server/db/schema.sql` in a throwaway local MySQL 8.0, normalises both (AUTO_INCREMENT counters, definers, index order) and diffs them. Exit 0 means they are equal. Anything else: read the diff (`-` production, `+` schema.sql), bring production or `schema.sql` (through a PR) in line, and run it again. Never baseline on a mismatch: the baseline would record migrations that production does not have.

**2. Baseline.** Use a user that can also create and fill `schema_migrations` (for example the `DB_USER` from `server/.env.production`, or the container's root):

```bash
read -rs DB_PASSWORD && export DB_PASSWORD
DB_HOST=host.docker.internal DB_PORT=13306 DB_USER=<user> DB_DATABASE=<db> \
  node scripts/baseline-db.mjs
```

It refuses when dbmate already reports an applied migration, and runs the step 1 check itself and refuses when it fails. Then it records every file in `server/db/migrations/` as applied without running any: dbmate applies an empty migration under each file's name, which creates `schema_migrations` and inserts the versions. It ends with `dbmate status`, every file marked `[X]`. `DROP USER 'schema_check'@'%';` afterwards.

Before step 3, check that the deploy's user can run DDL. On the host, in the runner's checkout of this repo (the deploy job's working directory, e.g. `~/actions-runner/_work/Megaweave/Megaweave`, which has `server/.env.production` after a deploy):

```bash
docker compose --profile tools run --rm -T db-tools sh -c \
  'MYSQL_PWD="${MIGRATION_DB_PASSWORD:-$DB_PASSWORD}" mysql --protocol=TCP -h "$DB_HOST" -P "${DB_PORT:-3306}" -u "${MIGRATION_DB_USER:-$DB_USER}" -e "SHOW GRANTS"'
docker compose --profile tools run --rm -T dbmate status
```

The grants need `ALTER, CREATE, INDEX, REFERENCES, TRIGGER` on `<db>` besides the usual `SELECT, INSERT, UPDATE, DELETE` (and `DROP` for an approved destructive migration). `status` marks every file `[X]` and ends with `Pending: 0`.

**3. Turn it on.**

```bash
gh variable set AUTO_MIGRATE --body true
gh variable set BACKUP_S3_URI --body s3://<bucket>/<prefix>   # optional, see above
```

**4. Verify on the next backend deploy.** In the `Deploy Backend (Docker)` job, `Back up and migrate the database` runs instead of the "Migrations skipped" notice and prints `No pending migrations` (or the pending files, the backup path and `Applied: <file>` for each). On the host, `ls -lh ~/megaweave-backups` shows the backup when a migration ran, and `dbmate status` (step 2) marks the new files `[X]`.

To pause, `gh variable set AUTO_MIGRATE --body false`; deploys go back to skipping migrations.

### Migration failed

The deploy stopped before `docker compose up`, so the old containers still run, and the backup taken just before is in `~/megaweave-backups`. The step log shows the file and the MySQL error. The failed file is not in `schema_migrations`.

- A file of only DML (INSERT, UPDATE, DELETE) ran in one transaction and was rolled back: fix it in a new PR and redeploy.
- A file with DDL may have applied the statements before the failing one (MySQL commits DDL implicitly). Compare with `SHOW CREATE TABLE`, then either finish the remaining statements by hand and record the file, `INSERT INTO schema_migrations (version) VALUES ('<14-digit version>');`, or undo the applied statements and fix the file in a PR. Re-run the failed jobs of the workflow run to deploy.

### Restoring a backup

The last resort: it loses every write since the backup. A migration is additive (ADR 0009), so when only the new code is broken, deploy the previous image instead (below) and keep the data.

1. Stop writes: `docker compose stop backend-api backend-worker` (in the runner's checkout).
2. Back up the current state too, so the restore can be undone: `BACKUP_KEEP=10 bash scripts/backup-db.sh`.
3. Pause automatic migrations: `gh variable set AUTO_MIGRATE --body false`. The dump contains `schema_migrations` as it was, so the next deploy would apply the same migration again.
4. Restore, as root inside the MySQL container (`<backup>` is a file in `~/megaweave-backups`):

   ```bash
   docker exec -i <mysql-container> sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -e "DROP DATABASE \`<db>\`; CREATE DATABASE \`<db>\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"'
   gunzip -c ~/megaweave-backups/<backup> |
     docker exec -i <mysql-container> sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot --default-character-set=utf8mb4 <db>'
   ```

   To try a backup first without touching `<db>`, load it into a scratch database (`CREATE DATABASE megaweave_restore ...`, then the same `gunzip` into `megaweave_restore`) and drop that afterwards.
5. Start the previous backend image: `docker pull ghcr.io/jasonjtw/megaweaving-backend:<previous sha>`, `docker tag ghcr.io/jasonjtw/megaweaving-backend:<previous sha> ghcr.io/jasonjtw/megaweaving-backend:latest`, `docker compose up -d backend-api backend-worker`.
6. Revert the migration on `main` through a PR before turning `AUTO_MIGRATE` back on.

# E2E environment

Playwright E2E tests run against an isolated stack that never touches production data or real third-party accounts. It uses its own ports and volumes, so it can run alongside the dev and benchmark stacks.

```bash
make e2e-up   # start MySQL, Redis, and the S3 mock; write the isolation markers
make e2e      # run Playwright (client/playwright.config.ts)
```

`make e2e` needs nothing else running. Playwright:

1. Starts the OpenAI and Resend mocks, API, worker, and client (reusing any that are already running locally).
2. Runs `pnpm run e2e:seed` to wipe all data and create the test account (`seed` project).
3. Signs in once through the API and saves the session (`setup` project).
4. Runs the specs in Desktop Chrome, Mobile Chrome, and Mobile Safari.

To run a piece by hand:

```bash
cd server
pnpm run e2e:seed         # reset data + test account
pnpm run e2e:mock-openai  # OpenAI embeddings mock on 127.0.0.1:28090
pnpm run e2e:mock-resend  # keeps the emails sent, 127.0.0.1:28091 (GET /emails?to=<address>)
pnpm run e2e:api          # API on https://localhost:8543
pnpm run e2e:worker       # BullMQ worker
cd ../client
pnpm run dev:e2e          # client on https://localhost:3100 (build dir .next-e2e)
pnpm run build:e2e && pnpm run start:e2e  # production build, served over HTTPS by e2e/serve-https.mjs
```

Every worktree uses this same stack (fixed ports, one database), so `make e2e` and `pnpm run test:e2e` hold a lock (`scripts/e2e-lock.sh`, in the git common dir): a second run waits for the first instead of wiping its data with its own seed. `make e2e-up`, `e2e-down` and `e2e-reset` wait for it too: from another worktree, `e2e-up` recreates MySQL (its mounts point at that worktree) and would stop a running suite mid-test. Running `pnpm exec playwright test` directly skips the lock. Playwright uses 5 workers locally (about 20% faster than 3 on a 10-core M1 Max) and 2 in CI. The E2E server processes run `ts-node --transpile-only`: `make typecheck` and CI check the types, so each of these processes skips its own type check (about 3 times faster to start, half the memory).

Locally the client runs `next dev`. With `CI` set, Playwright builds and serves the production build instead (`CI=1 pnpm exec playwright test` reproduces the CI run).

## Services

| Service | Image | Host port | Notes |
| --- | --- | --- | --- |
| MySQL | `mysql:8.0` | `127.0.0.1:23306` | Database `megaweave_e2e`; initialized from `server/db/schema.sql`, `reference-data.sql`, and `isolated-marker.sql` |
| Redis cache | `redis:7-alpine` | `127.0.0.1:26379` | Not persisted |
| Redis queue | `redis:7-alpine` | `127.0.0.1:26380` | Not persisted |
| Redis vector | `redis/redis-stack-server` | `127.0.0.1:26381` | Not persisted |
| S3 | `adobe/s3mock:5` | `127.0.0.1:29000` (HTTPS, self-signed) | Buckets `megaweave-e2e` and `megaweave-e2e-staging`; supports presigned URLs and CORS, no auth; data lives only in the container |

The S3 mock is served over HTTPS because WebKit blocks uploads from an HTTPS page to an HTTP loopback address. The image-resizer Lambda does not run, so thumbnail URLs return 404; specs assert on the original image instead.

| Command | Effect |
| --- | --- |
| `make e2e-up` | Start the stack and write the Redis markers |
| `make e2e-down` | Stop the stack and keep MySQL data |
| `make e2e-reset` | Delete MySQL data and re-initialize from the schema |
| `make e2e-seed` | Truncate every table except reference data, flush all three Redis instances, rebuild the vector index, and create the test account |

Redis does not persist data, so rerun `make e2e-up` after its containers restart to restore the markers.

## Configuration

`server/e2e.env` and `client/e2e.env` are committed and hold only local addresses, docker credentials, the test account, and fake API keys or placeholders. `pnpm run e2e:*` loads `server/e2e.env` with override, so shell variables cannot redirect a run to another database. The client E2E scripts load only `client/e2e.env`, never `.env.development`, so local and CI runs use the same configuration.

| Setting | Value |
| --- | --- |
| Client | `https://localhost:3100`, API `https://localhost:8543`, images from the S3 mock |
| Test account | `E2E_USER_EMAIL` / `E2E_USER_PASSWORD` in `server/e2e.env` |
| OpenAI, S3 | Fake keys; endpoints point to `127.0.0.1` (`OPENAI_BASE_URL`, `AWS_ENDPOINT_URL_S3`) |
| Resend, Lalamove, ECPay, Google | Fake keys or placeholders |

In the browser, `client/e2e/fixtures/base.ts` blocks ads, analytics, Google Maps, Facebook, Sentry, and every `megaweaving.net` host, and skips the first-visit tour.

## Writing specs

Tag a describe block `{ tag: "@one-browser" }` when its result cannot depend on the browser or the screen size (routing, metadata, page copy, a device emulated in script). Only Desktop Chrome runs it; everything else runs in all three projects.

| Import `test` from | When |
| --- | --- |
| `e2e/fixtures/base` | Guest pages |
| `e2e/fixtures/auth` | Signed-in pages; the session comes from `auth.setup.ts` |

Give created data a unique name (for example the project name plus `Date.now()`), because the three browser projects run in parallel against the same database.

## Mobile Safari times out on macOS

When WebKit's GPU process starts, it waits on a synchronous call to `coreaudiod`. If `coreaudiod` is stuck (it shows 100–200% CPU in `ps -Ao pcpu,comm -r | head`), WebKit pages render no frames, so every click times out "waiting for element to be visible, enabled and stable" and different Mobile Safari tests fail on every run. Chromium is unaffected, and so is CI (Linux). The `webkit preflight` project catches this before the Mobile Safari specs run and fails with the fix:

```bash
sudo killall coreaudiod   # launchd restarts it at once; audio drops for a second
```

Retrying does not help: each retry starts a new WebKit GPU process, which adds to the load on `coreaudiod`. Third-party audio drivers in `/Library/Audio/Plug-Ins/HAL/` make every new audio client more expensive for `coreaudiod`; remove the ones you do not use. Background: issue #148.

## CI

`.github/workflows/e2e.yml` runs the full suite on every pull request to `main`, on GitHub-hosted runners. This is the only automatic run: no git hook runs E2E (ADR 0006), so run the specs for the flow you changed before pushing. The workflow generates a throwaway localhost certificate, runs `make e2e-up`, then `pnpm exec playwright test`. The HTML report and failure traces are uploaded as the `playwright-report` artifact for 7 days.

A pull request that changes only files the E2E stack never loads (docs, workflows, agent skills, the mobile app, the repo's own scripts) skips the suite: the `E2E scope` job runs `node scripts/e2e-scope.mjs` on the PR's merge commit, and `E2E (Playwright)` shows as skipped, which counts as passing (ADR 0006, amendment 2026-12). A change to `e2e.yml` or `e2e-scope.mjs` itself always runs it. To run the suite anyway, start the workflow by hand (Actions → E2E → Run workflow).

`E2E (Playwright)` is a required check (`scripts/main-ruleset.json`).

## Remote targets

Set `E2E_BASE_URL`, `E2E_API_URL`, `E2E_USER_EMAIL`, and `E2E_USER_PASSWORD` to run the specs against a deployed environment. Playwright then starts no servers, skips the data reset, and does not block `megaweaving.net`. Specs that sign up new accounts (`e2e/fixtures/accounts.ts`) read the emails to them from the Resend mock, so they are skipped there.

## Safety gates

`make e2e-seed` uses the isolation guard shared with the benchmark runner (`server/src/isolation`) and refuses to modify anything unless every store is marked:

| Store | Marker |
| --- | --- |
| MySQL | table `isolated_environment` containing exactly one row, `megaweave-isolated` |
| Redis cache, queue, vector | key `isolated:environment` = `megaweave-isolated` |

All markers are verified before any data is deleted. Only `docker-compose.e2e.yml` creates them, so a production database or Redis instance cannot pass the check.

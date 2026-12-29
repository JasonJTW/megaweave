# Project Instructions

## Tech Stack
- **Frontend**: Next.js 16 (App Router, Turbopack), React 19, TypeScript, Tailwind CSS, Radix UI, SWR, Socket.io-client, Sentry
- **Backend**: Node.js, Express 4, TypeScript, Socket.IO (Redis adapter), MySQL2 (connection pool), Redis Stack (JSON + Vector Search HNSW), BullMQ
- **Third-Party Services**: AWS S3 (image storage), Resend (transactional email), OpenAI (text embeddings), ECPay (AIO payment gateway), Lalamove (delivery dispatch & tracking)
- **Tooling**: Docker Compose, ESLint 9/10 (Flat config), Prettier, Jest + ts-jest

## Code Style
- **Naming**:
  - Components: PascalCase (`MemberCard.tsx`, `AddToCart.tsx`)
  - Hooks: camelCase with `use` prefix (`useAuth.ts`, `useSocket.ts`)
  - Services/Utils: camelCase (`postService.ts`, `locationService.ts`)
  - Types/Interfaces: PascalCase (`CreatePostInput`, `UserSession`)
- **Validation**: Strict schema validation with Zod (`zod`) on incoming API payloads and environment variables.
- **Error Handling**: Wrap every async route handler in `asyncHandler` (`server/src/utils/asyncHandler.ts`): a rejection goes to `next` and the Express error middleware (Express 4 doesn't forward async rejections by itself; ESLint `no-misused-promises` flags an unwrapped handler), so a handler may let unexpected errors propagate instead of wrapping every `await` in `try/catch`; the protocol handlers named below still catch their own errors, because their callers expect a protocol response, not `{ code, errorMessage }`. Expected 4xx errors use `return next(new HttpError(status, code, message))` (`server/src/utils/httpError.ts`); `errorMiddleware` responds `{ code, errorMessage[, params] }` and never leaks internals on 5xx. Don't write `res.status(4xx/5xx).json(...)` in routes (exceptions: ECPay callback and Lalamove webhook protocol responses, dev-only `/sandbox/*`).
- **API Error Codes**: `server/src/utils/errorCodes.ts` is the single source. A new code needs a translation in the client `Errors` namespace (both locales; `client/__tests__/errorCodes.test.ts` enforces it). The client shows `translateApiError` / `useApiErrorMessage` output, never `errorMessage`. Validation: data the user typed into a form fails with `next(zodError)` → `VALIDATION_FAILED` ("check your input"); IDs, query params and other client-generated payloads fail with `INVALID_REQUEST` ("refresh and try again" — it means a client bug).
- **Database**: Parameterized raw SQL queries via `mysql2/promise` with transactions for multi-step mutations. Never interpolate untrusted values directly into SQL strings.

## Architecture Decisions
- **ADRs** (`docs/adr/`, vocabulary in `GLOSSARY.md`) record deliberate choices that look like bugs. Before changing or reviewing code that touches a decision's subject (weave giver/receiver, locale routing, org membership and audience tier, account linking and passwords, email verification, password reset, the `main` merge policy, contributor agents and issue claims, the review workflows, DB migrations), read the matching ADR. Changing an accepted ADR's decision is the maintainer's call, never a subagent's or an implementation choice.
- **Contributor agents**: agents run unattended on a contributor's subscription follow `docs/agents/contributing.md`.

## Review Standards
The CI review workflows apply `docs/agents/code-review.md` and `docs/agents/security-review.md`. Read them before reviewing a change; touching routes, auth, webhooks, secrets or workflows also needs the security one.

## Testing
- Run tests: `make test` or `cd server && pnpm test`
- Single test: `cd server && pnpm exec jest path/to/file.test.ts`
- DB tests: `*.db.test.ts` run against a real MySQL built from `server/db/schema.sql` (`cd server && pnpm run test:db`, part of `make test`, which starts an in-memory `mysql-test` itself via `scripts/ensure-test-db.sh`; needs Docker). Test SQL-heavy modules there through their interface; don't write fakes that match SQL text (ADR 0011).
- Test pattern: Unit and integration tests colocated or in `__tests__/` with `*.test.ts` naming.
- Force exit: `--forceExit` is configured in Jest for async handles/connections.

## Build & Run
- **Dev**:
  - All at once: `make dev` starts the local services, then client, server and worker in one terminal (`concurrently`, prefixed output); Ctrl+C stops all three, the containers keep running (`make redis-stop`)
  - Local services: `make dev-services` (alias `make redis`) starts Redis x3, MySQL (`127.0.0.1:3307`) and the S3 mock (`127.0.0.1:9000`) from `docker-compose.dev.yml`; `make dev-seed` loads the E2E fixtures, `make dev-db-reset` wipes and reinitialises. Dev never uses the production DB, bucket or Resend (`EMAIL_TRANSPORT=log`); see `docs/development.md`
  - Backend: `make dev-server` (or `cd server && pnpm run dev`) — runs nodemon with HTTPS/HTTP on port 8443
  - Frontend: `make dev-client` (or `cd client && pnpm run dev`) — Next.js dev server on port 3000
- **Typecheck**: `make typecheck` (runs `tsc --noEmit` across client and server)
- **Lint**: `make lint` / `make lint-fix` (ESLint on client and server)
- **Build**: `make build` (production build) or `make build-dev` (development build)

## Worktrees & Git Hooks
- `pnpm run setup:worktree` (repo root): links the main checkout's `.env*` files and localhost certificates into a worktree, then runs `pnpm install --frozen-lockfile` in the root, `client/` and `server/`. Run it in any worktree missing them. Every worktree gets its own `node_modules`; never symlink one.
- T3 Code runs that script on worktree creation once the user imports it from `t3.json` by hand: Settings → Projects → project → Actions → **Import scripts**. Remind them once.
- `lefthook.yml` (installed by the root `pnpm install --frozen-lockfile`) runs lint, typecheck and tests on commit; its output shows only failing jobs. Typecheck and tests run only when the commit touches `client/` or `server/` (or what `make test` runs on), the server unit tests only for the code the commit can affect (`scripts/server-tests.mjs`; `make test-unit` runs them all), and the DB tests (`make test-db`) only when it touches `server/` or their setup. Fix failures; never bypass a hook with `--no-verify`.
- **E2E** runs in CI on every PR, not on push; CI skips it when the PR changes nothing the E2E stack loads (`scripts/e2e-scope.mjs`, ADR 0006). When a change touches a flow that `client/e2e/` covers, run those specs before pushing: `bash scripts/e2e-lock.sh sh -c 'make e2e-up && cd client && E2E_BUILD=1 pnpm run test:e2e e2e/<name>.spec.ts'` (one lock hold, so no other worktree recreates the stack in between). Worktrees share one E2E stack, so `make e2e` and `make e2e-up`/`e2e-down`/`e2e-reset` wait for another worktree's run to finish (`scripts/e2e-lock.sh`).
- Don't commit while an E2E run is going: both compete for the CPU and timing-sensitive tests fail. Send a hook's output to a file (`git commit ... > commit.log 2>&1`), not through `tail`, so a failure can be read without rerunning it.

## Pull Requests
- Changes reach `main` only through a PR. The required checks are listed in `scripts/main-ruleset.json`. `DB migrations` passes an additive schema change with the `schema-changed` label and no review; a destructive or edited migration takes `needs-migration` and passes only with `migration-approved` (ADR 0009). `ADR decisions` (ADR 0010) passes a change to an accepted ADR's decision only with `adr-approved`. Both approval labels count only when an admin added them; an agent stops and asks instead. A review fails its check when it returns a blocking finding (`docs/agents/*.md` define blocking), and reuses a passing verdict while the PR's own diff is unchanged. Token pool, cache and onboarding: `docs/agents/review-workflows.md` (ADR 0008). Only merge commits are allowed.
- The ruleset and merge settings live on GitHub, not in git: `pnpm run setup:repo` applies `scripts/main-ruleset.json` (needs `gh` with admin rights; safe to re-run). If you add or rename a required job, update that file and re-run it.
- After opening a PR, enable auto-merge: `gh pr merge --auto --merge <PR>`. GitHub merges it once the required checks pass. Skip this for draft PRs, or when the user says to hold the merge.
- Then follow the PR until it merges: in T3 Code, `watch_pull_request` with `until: "merged"`; on each wake fix failing checks, blocking review findings and conflicts, push, and end the turn. Before fixing a blocking review finding, run `node scripts/review-pool.mjs rounds <PR>`: on `stop: true` (5 blocked rounds) leave the code as it is and give the maintainer the open findings with a recommendation: a simpler design that removes the mechanism they come from, or an "Accepted limits" section on the issue. Contributor agents do the same from their contribute thread (`.agents/skills/contribute/RUN.md`, Wake).
- The ruleset requires a PR to be up to date with `main`, so it is verified on the latest `main` before merging. When `main` moves or a PR turns on auto-merge, `update-auto-merge-branches.yml` merges `main` into every auto-merge PR (pushing with the `AUTO_UPDATE_TOKEN` PAT so the checks run again). A PR that conflicts with `main` needs a manual merge.
- If auto-merge stalls on a failing check, fix the failure and push. Never merge manually past a red check. If every required check is green, the PR is `CLEAN` and it is still open a few minutes later, GitHub's auto-merge missed it: merge it with `gh pr merge --merge <PR>`.

## Project Structure
- `client/app/`: Next.js App Router pages, layouts, and route handlers
- `client/components/`: Modular React components and Radix UI primitives
- `client/contexts/`: React context providers (Auth, Socket, Notification, Weave)
- `server/src/api.ts`: Central Express router aggregator
- `server/src/services/`: Core domain business logic (posts, feeds, payments, logistics)
- `server/src/queue/`: BullMQ queues and worker job definitions
- `server/src/utils/`: Database pool, Redis client, Socket.IO, S3 storage helpers
- `mobile/`: Expo (React Native) app with its own commands and rules; read `mobile/AGENTS.md` before changing it. It imports `client/messages/` and `server/src/utils/notificationTypes.ts`
- `services/image-resizer/`: AWS Lambda handler for automatic S3 image resizing via Sharp

## Conventions
- **Commits**: Conventional Commits style (`feat(scope): ...`, `fix(scope): ...`, `refactor(scope): ...`, `perf(scope): ...`).
- **Real-time Updates**: Socket.IO events for live notifications, chat, and Lalamove driver tracking.
- **Async Processing**: Heavy tasks (OpenAI embeddings, email dispatch, S3 uploads/deletions, hot score crons) must be deferred to BullMQ queues.
- **Tests**: A behaviour change ships with a test.
- **Env**: Add every new variable to `server/.env.example` or `client/.env.example` (both tracked; see `docs/development.md`).
- **Migrations**: dbmate files `server/db/migrations/YYYYMMDDHHMMSS_slug.sql` (`-- migrate:up`, then an empty `-- migrate:down`; format in `docs/agents/contributing.md`), applied on deploy by `dbmate migrate --strict` once `AUTO_MIGRATE` is on (ADR 0009, `docs/deployment.md`); additive only, never edit a merged one.
- **API contract**: `server/openapi.yaml` (OpenAPI 3.1) is the API contract. Update it in the same change as any route; `server/src/openapiContract.test.ts` fails when a registered route and the spec disagree. Errors are documented once as `ApiError`, not per route.

## Design: deep modules

Build **deep modules**: small interface, large implementation. Each module hides one decision or complexity behind a narrow API. Callers know the interface only.

- Extend before adding. Find the module that owns the concept (a service in `server/src/services/`, a hook, a component) and deepen it. Create a new module only for a new concept.
- Interface = everything a caller must know (signature, call order, errors, invariants). Keep it minimal. Push complexity inside.
- A function or class whose interface is as complex as its body is shallow. When you touch it, inline it or merge it into its neighbour.
- Extract shared code on the third occurrence, not before.
- Group by concept (**locality**): change, bugs, and knowledge about one concept live in one place.
- Put the **seam** where behaviour varies (I/O, vendors, config). Test through the interface.
- Components: one responsibility, explicit inputs and outputs. Compose small components. Variation comes from composition, not flag parameters.

Designing or refactoring module boundaries → use the `codebase-design` skill (`.agents/skills/codebase-design/`).

## Agent skills

### ECPay API Skill
讀取 `.ecpay-skill/<入口文件>` 作為 ECPay 整合知識庫入口。
完整指南位於 `.agents/skills/ecpay-skill/guides/`（29 份），即時 API 規格索引位於 `.agents/skills/ecpay-skill/references/`。

### Issue tracker

Issues and PRDs live as GitHub issues. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical triage roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` + `docs/adr/`). See `docs/agents/domain.md`.

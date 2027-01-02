# =============================================================================
# Megaweave — 根目錄 Makefile
# 使用方式：make <指令>
# =============================================================================

.PHONY: help dev dev-client dev-server dev-worker build build-dev test test-unit test-db e2e lint typecheck install \
        dev-services dev-services-recreate dev-db-reset dev-seed redis redis-stop logs clean \
        benchmark-up benchmark-down benchmark-reset \
        e2e-up e2e-down e2e-reset e2e-seed

# 預設：顯示說明
help:
	@echo ""
	@echo "Megaweave 開發指令"
	@echo "──────────────────────────────────────────"
	@echo "  make install      安裝所有依賴（client + server）"
	@echo "  make dev          一鍵啟動開發服務 + client + server + worker（Ctrl+C 全部關閉）"
	@echo "  make dev-client   啟動 Next.js 開發伺服器（:3000）"
	@echo "  make dev-server   啟動 API 開發伺服器（:8443）"
	@echo "  make dev-worker   啟動 BullMQ worker（email、embedding、S3、hot score）"
	@echo "  make dev-services 啟動開發用 Docker 服務（Redis:6379-6381, MySQL:3307, S3 mock:9000）"
	@echo "  make redis        同 make dev-services"
	@echo "  make dev-services-recreate  改了 docker-compose.dev.yml 後重建開發用容器（會中斷其他 worktree 的 DB 測試）"
	@echo "  make redis-stop   停止開發用 Docker 服務（保留資料）"
	@echo "  make dev-db-reset 刪除開發用 MySQL / S3 / Redis 資料並重新初始化"
	@echo "  make dev-seed     清空開發資料並建立測試帳號與 fixture（與 E2E 相同）"
	@echo "  make benchmark-up    啟動 benchmark 隔離環境（MySQL:13306, Redis:16379-16381）"
	@echo "  make benchmark-down  停止 benchmark 環境（保留 MySQL 資料）"
	@echo "  make benchmark-reset 刪除 benchmark MySQL 資料並重新初始化"
	@echo "  make build        Production build（client + server）"
	@echo "  make build-dev    Dev build（client + server）"
	@echo "  make test         執行所有測試（= test-unit + test-db）"
	@echo "  make test-unit    只跑不需要資料庫的測試（server、client）"
	@echo "  make test-db      只跑 server DB 測試（自動啟動測試用 MySQL）"
	@echo "  make e2e          執行 Playwright E2E 測試（需先 make e2e-up；自動啟動 API、worker、client）"
	@echo "  make e2e-up       啟動 E2E 隔離環境（MySQL:23306, Redis:26379-26381, S3:29000）"
	@echo "  make e2e-down     停止 E2E 環境（保留 MySQL 資料）"
	@echo "  make e2e-reset    刪除 E2E MySQL 資料並重新初始化"
	@echo "  make e2e-seed     清空 E2E 資料並重建測試帳號"
	@echo "  make lint         執行所有 linter"
	@echo "  make typecheck    TypeScript 型別檢查"
	@echo "  make logs         追蹤 Docker Compose 生產容器 log"
	@echo "  make clean        清除 build 產出"
	@echo ""

# -----------------------------------------------------------------------------
# 依賴安裝
# -----------------------------------------------------------------------------
install:
	@echo "📦 安裝 client 依賴..."
	cd client && pnpm install
	@echo "📦 安裝 server 依賴..."
	cd server && pnpm install
	@echo "✅ 安裝完成"

# -----------------------------------------------------------------------------
# 開發（請在不同 terminal 分別執行）
# -----------------------------------------------------------------------------
# 一個 terminal 起開發服務 + client + server + worker；Ctrl+C 一次關掉三個行程（容器保留，用 make redis-stop 關）
# 任一行程掛掉時其餘一起停，避免只剩半套在跑
dev: dev-services
	@test -x node_modules/.bin/concurrently || pnpm install --frozen-lockfile
	node_modules/.bin/concurrently --kill-others-on-fail --handle-input \
		--names "client,server,worker" --prefix-colors "cyan,green,magenta" \
		"$(MAKE) --no-print-directory dev-client" \
		"$(MAKE) --no-print-directory dev-server" \
		"$(MAKE) --no-print-directory dev-worker"

dev-client:
	cd client && pnpm run dev

dev-server:
	cd server && pnpm run dev

dev-worker:
	cd server && pnpm run dev:worker

# -----------------------------------------------------------------------------
# 開發用 Docker 服務（Redis x3、MySQL、S3 mock；詳見 docs/development.md）
# -----------------------------------------------------------------------------
# --no-recreate：每個 worktree 的 bind mount 路徑不同，沒有它會砍掉別的 worktree 正在用的容器
# （見 scripts/ensure-test-db.sh）；改了 docker-compose.dev.yml 要套用時跑 make dev-services-recreate
# dev-db-migrate.mjs：schema.sql 只在 volume 全新時匯入，之後合併的 migration 由它補上（保留資料）
dev-services:
	@sh scripts/ensure-docker.sh
	docker compose -f docker-compose.dev.yml up -d --wait --no-recreate redis-cache redis-queue redis-vector mysql s3
	docker compose -f docker-compose.dev.yml run --rm dev-marker
	@node scripts/dev-db-migrate.mjs
	@echo "✅ 開發服務已啟動："
	@echo "   [Cache]  redis://localhost:6379 (Session, Socket.IO, Cooldowns, Trending)"
	@echo "   [Queue]  redis://localhost:6380 (BullMQ, AOF enabled)"
	@echo "   [Vector] redis://localhost:6381 (HNSW Index, Embeddings)"
	@echo "   [Insight] UI：http://localhost:8001"
	@echo "   [MySQL]  127.0.0.1:3307 (megaweave_dev, user megaweave)"
	@echo "   [S3]     http://127.0.0.1:9000 (buckets megaweave-dev, megaweave-dev-staging)"

redis: dev-services

# 重建後的 cache Redis 沒有持久化，交給 dev-services 重寫隔離標記（make dev-seed 會檢查）
dev-services-recreate:
	@sh scripts/ensure-docker.sh
	docker compose -f docker-compose.dev.yml up -d --wait --force-recreate redis-cache redis-queue redis-vector mysql s3
	$(MAKE) dev-services

redis-stop:
	docker compose -f docker-compose.dev.yml down

dev-db-reset:
	docker compose -f docker-compose.dev.yml down -v
	$(MAKE) dev-services

dev-seed:
	cd server && pnpm run dev:seed

# -----------------------------------------------------------------------------
# Benchmark 隔離環境（詳見 docs/benchmark-runner.md）
# -----------------------------------------------------------------------------
benchmark-up:
	@sh scripts/ensure-docker.sh
	docker compose -f docker-compose.benchmark.yml up -d --wait mysql redis-cache redis-queue redis-vector
	docker compose -f docker-compose.benchmark.yml run --rm benchmark-marker

benchmark-down:
	docker compose -f docker-compose.benchmark.yml down

benchmark-reset:
	docker compose -f docker-compose.benchmark.yml down -v
	$(MAKE) benchmark-up

# -----------------------------------------------------------------------------
# E2E 隔離環境（詳見 docs/e2e.md）
# -----------------------------------------------------------------------------
# 所有 worktree 共用這套環境：重建容器（mount 指向另一個 worktree）或刪 volume 會讓正在跑的
# E2E 中途失敗，所以這幾個指令和 make e2e 一樣先等 E2E 鎖（scripts/e2e-lock.sh）。
# 不要在這些指令裡用 $(MAKE)：含 $(MAKE) 的行連 make -n 都會執行，down -v 就會真的刪資料
E2E_COMPOSE = docker compose -f docker-compose.e2e.yml
E2E_STACK_UP = $(E2E_COMPOSE) up -d --wait mysql redis-cache redis-queue redis-vector s3 && \
	$(E2E_COMPOSE) run --rm e2e-marker

e2e-up:
	@sh scripts/ensure-docker.sh
	@bash scripts/e2e-lock.sh sh -c '$(E2E_STACK_UP)'

e2e-down:
	@bash scripts/e2e-lock.sh $(E2E_COMPOSE) down

e2e-reset:
	@sh scripts/ensure-docker.sh
	@bash scripts/e2e-lock.sh sh -c '$(E2E_COMPOSE) down -v && $(E2E_STACK_UP)'

e2e-seed:
	cd server && pnpm run e2e:seed

# -----------------------------------------------------------------------------
# Build
# -----------------------------------------------------------------------------
build:
	@echo "🔨 Building client..."
	cd client && pnpm run build
	@echo "🔨 Building server..."
	cd server && pnpm run build
	@echo "✅ Build 完成"

build-dev:
	@echo "🔨 Building client (dev env)..."
	cd client && pnpm run build:dev
	@echo "🔨 Building server (dev env)..."
	cd server && pnpm run build:dev
	@echo "✅ Dev build 完成"

# -----------------------------------------------------------------------------
# 測試
# -----------------------------------------------------------------------------
test: test-unit test-db
	@echo "✅ 測試完成"

test-unit:
	@echo "🧪 執行 server 測試..."
	cd server && pnpm test --forceExit
	@echo "🧪 執行 client 單元測試..."
	cd client && pnpm test

test-db:
	@echo "🧪 執行 server DB 測試（自動啟動測試用 MySQL；CI 用 TEST_DB_* 指定自己的）..."
	@sh scripts/ensure-test-db.sh
	cd server && pnpm run test:db

e2e:
	@echo "🎭 執行 Playwright E2E 測試..."
	cd client && pnpm run test:e2e

# -----------------------------------------------------------------------------
# 程式碼品質
# -----------------------------------------------------------------------------
lint:
	@echo "🔍 Lint client..."
	cd client && pnpm run lint
	@echo "🔍 Lint server..."
	cd server && pnpm run lint
	@echo "✅ Lint 完成"

lint-fix:
	@echo "🔧 Lint fix client..."
	cd client && pnpm run lint:fix
	@echo "🔧 Lint fix server..."
	cd server && pnpm run lint:fix

typecheck:
	@echo "🔎 TypeScript 型別檢查 client..."
	cd client && pnpm run typecheck
	@echo "🔎 TypeScript 型別檢查 server..."
	cd server && pnpm run typecheck
	@echo "✅ Typecheck 完成"

# -----------------------------------------------------------------------------
# Docker Compose（生產）
# -----------------------------------------------------------------------------
up:
	docker compose up -d

down:
	docker compose down

logs:
	docker compose logs -f

logs-backend:
	docker compose logs -f backend-api backend-worker

logs-api:
	docker compose logs -f backend-api

logs-worker:
	docker compose logs -f backend-worker

logs-frontend:
	docker compose logs -f frontend

# -----------------------------------------------------------------------------
# 清理
# -----------------------------------------------------------------------------
clean:
	rm -rf client/.next client/tsconfig.tsbuildinfo
	rm -rf server/dist server/tsconfig.tsbuildinfo
	@echo "🧹 Build 產出已清除"

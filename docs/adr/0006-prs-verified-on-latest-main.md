# PR 一定要在最新的 main 上通過檢查才合併，落後時由 workflow 自動合入 main；PR 只改 E2E 環境不載入的檔案時 CI 跳過 E2E；E2E 只在 CI 自動跑，push 前不跑

`main` 的 ruleset 開啟「Require branches to be up to date」（`strict_required_status_checks_policy: true`）：PR 落後 main 時不能合併，必須先合入最新的 main，再重跑 E2E 與所有 review。這樣兩個各自通過的 PR 不會在 main 上組合出沒驗證過的狀態。代價是每次 main 前進，其他 PR 都要重跑一輪檢查，這是刻意接受的。

**修訂（2026-11）**：review 改由三個訂閱分擔（ADR 0008）之後，「每次 main 前進就重跑所有 review」的費用落在貢獻者的訂閱額度上，而且會隨開著的 PR 數量倍增。review 讀的是 PR 自己的 diff，diff 沒變時重跑不會得出新結論；驗證「與最新 main 組合後會不會壞」的是 E2E。所以 review 的判定以 PR 相對 merge-base 的 diff 雜湊快取：雜湊與上次通過 review 時相同，就沿用上次的判定，不再呼叫模型；E2E 照舊在每次合入 main 後重跑。

**修訂（2026-12，改變決策，維護者核准）**：只改 E2E 環境不會載入的檔案（文件、workflow、agent skill、repo 自己的腳本）的 PR，CI 跳過 E2E；上面「E2E 照舊在每次合入 main 後重跑」從此只適用於改到其他檔案的 PR。這種 PR 合入 main 後，受測的 app 程式碼和現在的 main 完全相同；main 的每個 app 改動合併前都在當時最新的 main 上跑過 E2E，所以再跑一次只會得到同樣的結果，卻要花一個 runner 約 7 分鐘，而且每次 main 前進都會再跑。這不是快取：判斷依據是 PR 合入 main 後的 merge commit 相對 main 改了哪些檔案（`scripts/e2e-scope.mjs`），不是上次的結果；PR 只要改到任何 app 檔案，就照舊在最新的 main 上完整重跑。`.github/workflows/e2e.yml` 先跑 `E2E scope` job 做判斷，必要檢查 `E2E (Playwright)` 只在判斷明確是 skip 時跳過（被 `if` 跳過的 job 對必要檢查算通過）；判斷失敗、讀不到 diff 或手動觸發時一律照跑。改到 `e2e.yml` 或 `e2e-scope.mjs` 本身也照跑，避免壞掉的 E2E workflow 或判斷規則在沒跑過 E2E 的情況下合併。

**修訂（2026-12-29，改變決策，維護者核准）**：pre-push hook 不再跑 E2E，自動執行的只剩 CI 那次。原本同一套測試在 push 前和 PR 上各跑一次，而所有 worktree 共用一套本機 E2E stack，多個 worktree 一起 push 就要排隊，每次還佔用 Mac 約 5 個核心 2–3 分鐘。CI 的 `E2E (Playwright)` 是必要檢查，沒通過就不能合併，拿掉本機那次不會讓壞的改動進 main。代價是失敗要等 CI 跑完才知道，而且只 push、沒開 PR 的分支不會跑 E2E；所以改到 `client/e2e/` 涵蓋的流程時，push 前先手動跑相關的 spec（`AGENTS.md`）。

GitHub 的 merge queue 能做到同樣的事而且會排隊，但只開放給 organization 擁有的 repo，這個 repo 掛在個人帳號下，所以改用 `.github/workflows/update-auto-merge-branches.yml`：main 每次被 push，或有 PR 開啟 auto-merge 時，就對所有開了 auto-merge、非草稿、同 repo 的 PR 執行 `gh pr update-branch`。開啟 auto-merge 也要觸發，因為在 main 最後一次 push 之後才開的 PR 一開始就落後，只靠 push 觸發的話，要等到 main 下一次移動才會被更新。這個觸發用 `pull_request_target`，執行的是 main 上的 workflow 定義，PR 改不到持有 token 的 job；job 不 checkout PR 程式碼，也不讀 PR 可控制的文字。它用 `AUTO_UPDATE_TOKEN`（只限這個 repo 的 fine-grained PAT，Contents／Pull requests／Workflows 讀寫）推送，因為用 `GITHUB_TOKEN` 推的 commit 不會觸發新的 workflow，必要檢查不會重跑，auto-merge 會永遠卡住。

分支規則只放在 ruleset（`scripts/main-ruleset.json`）。`scripts/setup-repo.sh` 會在確認 ruleset 已生效後刪掉舊式 branch protection，避免兩套規則疊加、而 repo 裡看不到其中一套。

## Consequences

- 不要把 `strict_required_status_checks_policy` 改回 `false`，也不要用 `GITHUB_TOKEN` 取代 `AUTO_UPDATE_TOKEN`。
- 不要把 review 的快取鍵改成 head commit：合入 main 會產生新 commit，快取就永遠不會命中。也不要快取 E2E：會改到 app 程式碼的 PR，每次合入 main 後都要重跑。
- 多個 PR 同時開 auto-merge 時會一起被更新，先通過的先合，其餘再被更新一次；會多跑幾輪檢查，但不需要人介入。
- 跟 main 有衝突的 PR 不會被更新（workflow 只留 warning），需要手動合入 main。
- `AUTO_UPDATE_TOKEN` 過期或被撤銷時，workflow 會留下 warning 並略過，PR 落後時又要手動按「Update branch」。
- repo 若移到 organization，可以改用 merge queue（required workflow 要加 `merge_group` 觸發），並移除這個 workflow。
- 判斷規則在 `scripts/e2e-scope.mjs` 的 `OUTSIDE_E2E`。只有確定 E2E 環境（client、server、`docker-compose.e2e.yml`、Makefile 和它呼叫的腳本）完全不讀的路徑才能加進去；不確定就不要加。

# 排程的 contribute run 最多同時處理 3 張認領（停在決策點的 PR 不計），手動的由人決定張數，每張一個 worktree，只有 orchestrator 寫 GitHub

ADR 0007／0012 的 Agent run 一次只解一張 issue，一天排程 3 次，每位貢獻者最多 3 個未合併的 agent PR。一張 issue 的 run 大部分時間在讀 issue、跑 TDD、等 hook，模型在等待時閒著；可接的 issue 堆著，產出被 run 的次數卡住，而不是被模型的速度卡住。Matt Pocock 的 `implement-spec` skill 用一個 orchestrator 對 task graph 的 frontier 平行開 implementer subagent，每個在自己的 worktree 裡跑 TDD。維護者決定（2026-12）在 contribute 採用同樣的做法，但每張 issue 仍然各開一個 PR（不像 `implement-spec` 合進一條 integration branch），沿用 ADR 0007 的認領與 review：

- **容量 3。**（2026-12-30 起只限制排程的 run，見文末修訂。）每位貢獻者最多 3 個未合併的 `agent/<login>/` PR（原本從 3 提高到 5，維護者決定 2026-12 降回 3）；一次 run 的認領數（續做的加新認領的）也以此為上限，還沒有 PR 的認領要算在內，因為它出貨時會開一個（`agent.mjs` 的 `MAX_OPEN_PRS`）。停在決策點的 PR（對應 issue 標了 `needs-info` 或 `ready-for-human`，見 ADR 0014）不算：它在等維護者，不佔 run 的工作量；算進去的話，幾個待決問題就會讓貢獻者整個停工（維護者決定，2026-12，PR #279）。名額以 issue 計：同一張 issue 意外有兩個 PR 時只算一個。
- **run 的 thread 是 orchestrator。** 它依序認領（ADR 0007 的 timeline 比對不變）、為每張認領建立 worktree（`worktree.sh`，放在 clone 旁邊的 `<clone>-worktrees/`，不放進 clone，免得 Jest、ESLint、tsc 掃到其他 worktree），同時對每張開一個 implementer subagent，等全部回報後逐張出貨。clone 本身一直停在 `origin/main`（2026-12-30 起是 orchestrator 專用的 worktree，見 ADR 0012 修訂），ADR 0012「同一個 clone 不會有兩個 run 同時切分支」仍然成立：平行的是 worktree，不是 clone。
- **只有 orchestrator 寫 GitHub。** implementer 只讀 issue、只 commit，不 push、不留言、不改 label、不開 PR。讀 issue 內文的 subagent 拿不到寫入動作，prompt injection 能碰到的範圍就只有它自己的 worktree。
- **共用資源的隔離。** 每個 linked worktree 的 DB 測試用自己的資料庫（`megaweave_wt_<hash>_test`，見 `server/src/testUtils/db/connection.ts`），因為 `globalSetup` 每次都 DROP 再重建，而所有 worktree 共用同一個 dev MySQL。E2E stack 只有一套，所以 implementer 不跑 E2E，orchestrator 逐張出貨，push 前只跑受影響的 spec（`scripts/e2e-lock.sh` 讓同時的執行排隊），完整的 E2E 由 CI 在 PR 上跑（ADR 0006，2026-12-29 修訂）。

曾考慮照搬 `implement-spec` 的 integration branch（一個 spec 一個 PR，只跑一次 E2E 和 review），但那要讓 `agent.mjs` 一次認領一整組 issue，PR 也變大；先做每張一個 PR，等 issue 普遍用 `/to-tickets` 切成有 blocking edge 的 tickets 再評估。

## Consequences

- **額度消耗變快。** 平行只縮短等待時間，不省 token；3 個 implementer 會在一次 run 裡用掉約 3 倍額度。額度不夠時 run 會被切斷，所以 implementer 綠燈就 commit，worktree 留在磁碟上，下一次 run 的 `worktree.sh` 會重用它（含未 commit 的改動）。
- **本機資源。** 3 個 worktree 各有自己的 `node_modules`，同時跑 typecheck 和 Jest；Docker 的 MySQL 也同時服務 3 個測試庫。機器吃不消時應降低 `MAX_OPEN_PRS`，而不是讓 implementer 共用 worktree。
- **出貨是序列的。** E2E stack 只有一套，受影響的 spec 逐張跑；跑的時候 orchestrator 在等，不再呼叫模型。
- **worktree 在 PR 合併後才刪。** `prepare.sh` 每次 run 開頭呼叫 `worktree.sh prune`，刪掉分支已併入 `origin/main`、遠端分支已刪、而且沒有未 commit 改動的 worktree。PR 被關掉沒合併的 worktree 會留著，等人手動清。
- PR wake 仍由 orchestrator 自己在該 PR 的 worktree 裡處理，一次一個，不開 subagent。

## 修訂（2026-12-30）

維護者決定：人用 `contribute-run` 啟動的 run 由輸入的數字決定張數，一次全部認領並同時處理，不受容量 3 限制，也不看已開的 PR。啟動的人在場，知道自己的額度和電腦撐不撐得住；容量 3 防的是沒人看著的排程一直累積 PR。排程照舊：手動 run 留下的 PR 仍算在它的容量裡，降到 3 個以下之前不認領新的；中途斷掉的手動 run 若留下超過 3 張認領，排程一次續做 3 張，其餘留到之後。

# 貢獻者的 agent 一律在 T3 Code 裡、從專屬的 worktree 跑，排程與追蹤 PR 都交給 T3

ADR 0007 的貢獻者 agent 原本由系統的 launchd／cron 呼叫 `run.sh`，每次 run 開完 PR、打開 auto-merge 就結束。PR 之後的 check 失敗、review 意見與衝突要等下一次排程（4～6 小時後）才有人處理；維護者自己開的 PR 也常在開完之後就沒人追。維護者已經用 T3 Code，它能在 PR 有變化時叫醒同一個 thread（`watch_pull_request`），也能排程（`schedule_task`）。為了讓所有人的環境一致、好管理也好除錯，維護者決定（2026-12）：

- **T3 Code 是必備工具。** 每位貢獻者都用 `pingdotgg/t3code` 的 stable release，版本不低於維護者目前的版本，並開啟自動更新。Claude Code 或 Codex 都跑在 T3 Code 裡面。
- **排程用 T3 scheduled task**，綁在每人一個專用的 **contribute thread**（`bindToCurrentThread`，每次 `freshSession`）。排程的 run 和 PR 的 wake 都在這個 thread 裡依序執行，所以同一個 clone 不會有兩個 run 同時切分支，不再需要 `run.sh` 的 lock。（2026-12-30：run 不再切換這個 clone 的分支，理由見文末修訂；一個 thread 的決定不變。）
- **每個 PR 都盯到 merge 為止。** run 開完 PR 後呼叫 `watch_pull_request`（`until: "merged"`）；被叫醒時修 check、修 blocking 的 review 意見、解衝突，push 完就結束。維護者自己的 session 也一樣（`AGENTS.md`，Pull Requests）。
- **每次 run 和 wake 都從最新的 `origin/main` 開始**（`prepare.sh`），所以 skill 與規則一合併進 main，下一次 run 就會用上。

## Consequences

- **模型不再寫死在命令列。** T3 用 contribute thread 設定的模型。SETUP 會把它設成最低模型；每次 run 由 agent 自己核對模型（RUN.md 第 1 步），CI 的 `Model:` 檢查仍然有效。缺點是 agent 回報的是自己的模型，不是外部強制的設定。
- **權限模式由貢獻者在 T3 的介面上選。** contribute thread 不准用 full access 或 bypass：Claude Code 用 auto mode，Codex 用會自動審查升權的模式。工具無法強制這一點，只能靠 SETUP 時當面確認。
- **T3 Code 要開著、電腦要醒著，排程才會跑。** 錯過的 run 不會補跑，由下一次接手。
- **main 上的改動會直接在貢獻者的電腦上、以他們的權限執行。** `.agents/skills/` 或 `AGENTS.md` 的改動合併後，下一次 run 就照新規則做事。agent 開的 PR 若改到這些檔案，目前只有 review 把關；要不要強制 code-owner review 是另一個決定。
- **PR wake 會多花額度。** 每次 wake 都是一輪新的模型呼叫。T3 在連續 10 次都只有留言更新時會停止追蹤。
- 不再支援 launchd／cron 和 ChatGPT desktop app 的 Scheduled task。

## 修訂（2026-12）

一次 run 不再只解一張 issue：run 的 thread 當 orchestrator，最多同時處理 3 張認領，每張一個 worktree 與 implementer subagent，見 ADR 0013。clone 本身仍只由這個 thread 依序操作。

## 修訂（2026-12-30）

- run 不再切換 contribute thread 所在 checkout 的分支。`prepare.sh` 在旁邊維護一個 orchestrator 專用的 worktree（`<clone>-worktrees/orchestrator`），停在最新的 `origin/main`，所有 run 和 wake 都從那裡執行；人可以放心在原本的 checkout 工作。這次修訂之前就設好排程的人，要先照 `CONTRIBUTING.md` 的「從舊版升級」暫停排程、更新 checkout 與 prompt；做完之前，舊的排程 prompt 仍會執行 checkout 裡舊的 `prepare.sh`，自己的工作請放在另一個 clone。過渡期例外（維護者接受，#497）：checkout 還停在這次修訂之前的分支時，PR 的 wake 可能讀到舊的 skill 與 `prepare.sh`，把沒有未 commit 改動的 checkout 切到 `origin/main`；checkout 換到含這次修訂的分支後就不再發生。
- 每次 run 和 wake 會核對 thread 的 `runtimeMode` 是 `auto`，不是就停下（RUN.md 第 1 步），權限模式不再只靠 SETUP 時確認。
- 仍然只有一個 thread：同一個帳號的 run 會續做同一批認領，也共用 orchestrator 的 worktree，兩個同時跑會改到同一張 issue。手動的 run 也只在這裡跑。過渡期例外（維護者接受，#497）：舊 thread 已在追蹤的 PR 不會移過來，合併或關閉前仍會在舊 thread 被叫醒。

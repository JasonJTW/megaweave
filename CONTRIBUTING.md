# 貢獻者：用自己的訂閱跑 agent

你的 agent 會在你電腦上的 T3 Code 裡依排程（每天 3 次）認領本 repo 的 issue、寫測試與程式、開 PR，並一路追蹤 PR 直到合併。你的訂閱也會分擔 CI 上的 PR review。規則見 [`docs/agents/contributing.md`](docs/agents/contributing.md)；你不會拿到任何正式環境的密鑰，開發與測試都在本機的 E2E 環境（Docker）裡進行。

## 事前準備

- macOS 或 Linux（Windows 請在 WSL2 裡進行）
- 維護者寄給你的 collaborator 邀請（Write 權限）；agent 會幫你接受

## 唯一的手動步驟：安裝 agent CLI 並登入

子毅與 Cyrus 都用 ChatGPT Plus / Pro → Codex：

```bash
npm i -g @openai/codex   # 需要 Node.js；macOS 也可以 brew install codex
codex login              # 選 Sign in with ChatGPT
```

其他用 Claude Pro / Max 的貢獻者 → Claude Code：

```bash
curl -fsSL https://claude.ai/install.sh | bash
claude   # 第一次啟動時用你的 Claude 帳號登入
```

## 交給 agent

**第一段：在終端機。** 在任何資料夾啟動 `claude` 或 `codex`，貼上這段：

```
Fetch https://raw.githubusercontent.com/JasonJTW/megaweave/main/.agents/skills/contribute/BOOTSTRAP.md with curl, then follow it.
```

它會先確認 git、clone repo（預設 `~/megaweave-agent`，run 都在它旁邊的 `~/megaweave-agent-worktrees/` 裡工作，不會動到這份 clone；那個資料夾只給 agent 用，合併後會自動清理，請不要放自己的東西，也不要換成連結），接著問你是誰，再一項項檢查並帶你完成設定：GitHub 登入與邀請、git 身分、Docker、Node 22、pnpm、專案依賴、E2E、你的 review 憑證（你自己存成 repo secret，不用交給任何人），最後安裝 T3 Code（必備，所有人用同一套，見 ADR 0012）。需要密碼、瀏覽器或點視窗的步驟，它會給你指令或說明，等你做完。

已經 clone 好的話，也可以在 clone 裡直接輸入 `/contribute`（Claude Code）或 `$contribute`（Codex）。

**第二段：在 T3 Code。** 照它的指示打開 T3 Code、把這個 clone 加成專案、開一個新的 thread，再輸入一次 `/contribute` 或 `$contribute`。它會設定模型、確認權限模式，並建立暫停中的排程。這個 thread 就是你的 contribute thread：之後每次 run 和 PR 的進度都在這裡，請把它改名為「Megaweave contribute」，不要封存，也不要拿來做別的事。

**試跑，再開排程。** setup 最後會請你在這個 thread 送出一次 run 的指令當作試跑。跑完請告訴維護者；他看過之後，你再輸入 `/contribute 開啟排程`（Codex 用 `$contribute`）。

**從舊版升級。** 2026-12-30 以前就設好排程的人，請先做完這三步，才在這份 clone 裡做自己的事；在那之前，舊的排程會切換它的分支，或因為有未 commit 的改動而跳過：

1. 在 T3 Code 暫停所有「Megaweave contribute」排程，等進行中的 run 結束。
2. 在 clone 裡執行 `git switch main && git pull`。
3. 在 contribute thread 輸入 `/contribute 開啟排程`（Codex 用 `$contribute`）。它會先更新每個排程的 prompt、確認無誤，再重新開啟。

**手動跑一次。** 不想等排程時，在 contribute thread 輸入 `/contribute-run 5`（Codex 用 `$contribute-run 5`），數字是要解幾張 issue，不填就是 3 張。它會立刻認領 5 張並同時開始做（上次沒做完的優先，算在 5 張裡），張數越多，額度和電腦資源用得越快。未合併的 PR 降到 3 個以下之前，排程不會認領新的 issue。

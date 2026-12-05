# 貢獻者：用自己的訂閱跑 agent

你的 agent 會在你電腦上的 T3 Code 裡依排程（每天 3 次）認領本 repo 的 issue、寫測試與程式、開 PR，並一路追蹤 PR 直到合併。你的訂閱也會分擔 CI 上的 PR review。規則見 [`docs/agents/contributing.md`](docs/agents/contributing.md)；你不會拿到任何正式環境的密鑰，開發與測試都在本機的 E2E 環境（Docker）裡進行。

## 事前準備

- macOS 或 Linux（Windows 請在 WSL2 裡進行）
- 維護者寄給你的 collaborator 邀請（Write 權限），先到 GitHub 接受

## 兩個手動步驟

skill 要等這兩步做完才能載入，請自己動手：

**1. 安裝 agent CLI 並登入**（擇一，看你的訂閱）

- 子毅（Claude Pro / Max）→ Claude Code：

  ```bash
  curl -fsSL https://claude.ai/install.sh | bash
  claude   # 第一次啟動時用你的 Claude 帳號登入
  ```

- Cyrus（ChatGPT Plus / Pro）→ Codex：

  ```bash
  npm i -g @openai/codex   # 需要 Node.js
  codex login              # 選 Sign in with ChatGPT
  ```

**2. Clone repo**（沒有 `git` 時，macOS 先跑 `xcode-select --install`）

```bash
git clone --recurse-submodules https://github.com/JasonJTW/megaweave.git
cd megaweave
```

這個 clone 之後就給 agent 用：排程的 run 會在這裡切換分支。你自己要動手改的東西請放在另一個 clone。

## 交給 setup skill

**第一段：在終端機。** 在 clone 裡啟動 `claude` 或 `codex`，輸入：

- Claude Code：`/contribute`
- Codex：`$contribute`

它會先問你是誰，再一項項檢查並帶你完成設定：GitHub 登入與權限、git 身分、Docker、Node 22、`npm ci`、E2E、你的 review 憑證（你自己存成 repo secret，不用交給任何人），最後安裝 T3 Code（必備，所有人用同一套，見 ADR 0012）。

**第二段：在 T3 Code。** 照它的指示打開 T3 Code、把這個 clone 加成專案、開一個新的 thread，再輸入一次 `/contribute` 或 `$contribute`。它會設定模型、確認權限模式，並建立暫停中的排程。這個 thread 就是你的 contribute thread：之後每次 run 和 PR 的進度都在這裡，請把它改名為「Megaweave contribute」，不要封存，也不要拿來做別的事。

**試跑，再開排程。** setup 最後會請你在這個 thread 送出一次 run 的指令當作試跑。跑完請告訴維護者；他看過之後，你再輸入 `/contribute 開啟排程`（Codex 用 `$contribute`）。

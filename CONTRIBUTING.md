# 貢獻者：用自己的訂閱跑 agent

你的 agent 會在你電腦上的 T3 Code 裡依排程（每天 3 次）認領本 repo 的 issue、寫測試與程式、開 PR，並一路追蹤 PR 直到合併。規則見 [`docs/agents/contributing.md`](docs/agents/contributing.md)；你不會拿到任何正式環境的密鑰，開發與測試都在本機的 E2E 環境（Docker）裡進行。

## 事前準備

- macOS 或 Linux（Windows 請在 WSL2 裡進行）
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)：pre-push hook 會跑 E2E，需要它
- 維護者寄給你的 collaborator 邀請（Write 權限），先到 GitHub 接受

## 四個手動步驟

skill 要等這四步做完才能載入，請自己動手：

**0. 安裝 T3 Code**（必備，所有人用同一套，見 ADR 0012）

- macOS：`brew install --cask t3-code`，或到 [Releases](https://github.com/pingdotgg/t3code/releases) 下載
- Linux：從 [Releases](https://github.com/pingdotgg/t3code/releases) 下載 `.deb` 或 AppImage

用 stable 版（不要用 nightly），版本至少 0.1.13，並保持自動更新。設成開機自動啟動：排程只有在 T3 Code 開著、電腦醒著的時候才會跑。

**1. 安裝 agent CLI**（擇一，看你的訂閱；T3 Code 會用它）

- Claude Pro / Max → Claude Code：

  ```bash
  curl -fsSL https://claude.ai/install.sh | bash
  claude   # 第一次啟動時用你的 Claude 帳號登入
  ```

- ChatGPT Plus / Pro → Codex：

  ```bash
  npm i -g @openai/codex   # 需要 Node.js；或改裝 ChatGPT desktop app
  codex login              # 選 Sign in with ChatGPT
  ```

**2. 登入 GitHub**

沒有 `git` 或 `gh` 時先裝（macOS：`xcode-select --install`、`brew install gh`；Linux 見 [cli.github.com](https://cli.github.com)）。

```bash
gh auth login        # GitHub.com → HTTPS → 用瀏覽器登入
gh auth setup-git
git config --global user.name  "你的 GitHub 名稱"
git config --global user.email "<id>+<login>@users.noreply.github.com"   # 建議用 noreply；id 用 gh api user --jq .id 查
```

**3. Clone repo**

```bash
git clone --recurse-submodules https://github.com/JasonJTW/megaweave.git
cd megaweave
```

這個 clone 之後就給 agent 用：排程的 run 會在這裡切換分支。你自己要動手改的東西請放在另一個 clone。

## 交給 agent

在 T3 Code 裡把這個 clone 加成專案，開一個新的 thread（用 Claude Code 或 Codex），執行 `contribute` skill：

- Claude Code：輸入 `/contribute`
- Codex：輸入 `$contribute`

它會一項項檢查並帶你完成剩下的設定（Docker、Node 22、`npm ci`、E2E、GitHub 權限、模型、權限模式），最後在你確認後建立 T3 排程。這個 thread 就是你的 contribute thread：之後每次 run 和 PR 的進度都在這裡，請把它改名為「Megaweave contribute」，不要封存，也不要拿來做別的事。

# Setup mode

One-time, with the contributor at the keyboard. Talk to them in Traditional Chinese; keep commands in English. Setup happens in two places:

- **Terminal**: right after cloning, they started Claude Code or Codex in the clone and typed `/contribute` (Claude Code) or `$contribute` (Codex), or [BOOTSTRAP.md](BOOTSTRAP.md) cloned it and sent you here. Do checks 1 to 13; check 13 installs T3 Code and hands over to it.
- **T3 Code**: they opened the clone in T3 Code and typed the same command in a new thread. That thread becomes their **contribute thread**: the scheduled runs and the PR-watch wakes all run in it, one at a time. Re-run checks 1 to 13 (they should pass at once; never redo check 12 when its secret is already set), then 14 to 17 and the Schedule.

You are in T3 Code when its tools `schedule_task`, `watch_pull_request` and `t3_thread_configure` are available (load them with your tool search if they are deferred).

For each check: run it, and when it fails, explain the fix, run it yourself when it needs no password, browser or GUI, otherwise give them the exact command and wait. A check is done when its command shows the stated result. At the end, show the list with each check's result. Learn the **harness** (`claude` for Claude Code, `codex` for Codex) and the **OS** (`uname`) first. macOS and Linux are supported; on Windows, use WSL2 and the Linux path.

## Contributors

| Who | Harness | Review credential (check 12) | Schedule (local) |
| --- | --- | --- | --- |
| 子毅 | Codex | `CODEX_AUTH_JSON_ZIYI` | 10:00, 15:00, 21:00 |
| Cyrus | Codex | `CODEX_AUTH_JSON` | 11:00, 16:00, 22:00 |

## Checks

1. **Who**: ask who they are, as a choice: 子毅 (Codex), Cyrus (Codex), or someone else. Their harness must match the table; otherwise stop and tell them to start the other CLI. Someone else skips check 12; tell them to ask the maintainer whether their subscription should join the review pool.
2. **Clone**: `git remote get-url origin` points at `JasonJTW/megaweave`; `git submodule update --init` succeeds. Tell them runs work in worktrees beside this clone (`<clone>-worktrees/`) and leave the clone itself alone.
3. **GitHub**: `gh --version` works (macOS `brew install gh`; Linux cli.github.com). `gh auth status` is logged in (they run `gh auth login`: GitHub.com, HTTPS, browser). `gh api repos/JasonJTW/megaweave --jq .permissions.push` prints `true`; otherwise accept their pending invite yourself: `gh api user/repository_invitations --jq '.[] | select(.repository.full_name == "JasonJTW/megaweave") | .id'`, then `gh api -X PATCH user/repository_invitations/<id>`. No invite: stop and tell them to send their GitHub login (`gh api user --jq .login`) to the maintainer for one with Write. Then `gh auth setup-git`, so `git push` uses the same login.
4. **Git identity**: `git config --global user.name` and `user.email` are set and belong to their GitHub account (`gh api user --jq '.login, .id'`). Suggest the noreply address `<id>+<login>@users.noreply.github.com`.
5. **Docker**: `docker info` succeeds. Missing on macOS: `brew install --cask docker-desktop` (install Homebrew first from brew.sh if `brew` is missing; both may ask for their password, so they run them), then `open -a Docker`; they accept the terms in its window and turn on "Start Docker Desktop when you sign in". Linux: Docker Engine from docs.docker.com/engine/install (they run the `sudo` steps), plus `sudo usermod -aG docker $USER` and a new login. Give it at least 8 GB of memory (Settings → Resources).
6. **Node 22** (CI's version): `node --version` starts with `v22`. Fix with nvm, which needs no password: install it if missing (`curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash`), then `. "$HOME/.nvm/nvm.sh" && nvm install 22 && nvm alias default 22`. Then **pnpm 12**: `pnpm --version`, or install it with `npm install -g pnpm@12`.
7. **Dependencies and hooks**: `pnpm install --frozen-lockfile && pnpm -C client install --frozen-lockfile && pnpm -C server install --frozen-lockfile`; then `.git/hooks/pre-commit` and `.git/hooks/pre-push` exist (lefthook installs them).
8. **Browsers**: `cd client && pnpm exec playwright install chromium webkit` (Linux: add `--with-deps`).
9. **Local certificates**: `server/cert/localhost.{crt,key}` and `client/certificates/localhost{,-key}.pem` exist. Create them as CI does:

   ```bash
   mkdir -p server/cert client/certificates
   openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=localhost" \
     -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
     -keyout server/cert/localhost.key -out server/cert/localhost.crt
   cp server/cert/localhost.key client/certificates/localhost-key.pem
   cp server/cert/localhost.crt client/certificates/localhost.pem
   ```

10. **Tests and E2E stack**: `make test` passes (its first run starts the in-memory `mysql-test` from `docker-compose.dev.yml`). Then `make e2e-up` ends healthy, then `E2E_BUILD=1 make e2e` passes (expect a few minutes; more on a slow machine). Runs use this stack to check the affected specs before a push, so fix a failure before going on.
11. **Skills**: Codex reads this repo's `.agents/skills/`, so nothing to install. Claude Code: `claude plugin marketplace add mattpocock/skills && claude plugin install mattpocock-skills@mattpocock` (the interactive engineering skills; scheduled runs read the repo copies directly).
12. **Review credential**: the CI reviews also run on their subscription (`docs/agents/review-workflows.md`). They store it as a repo secret themselves: `gh secret set` encrypts it on their machine, so it never passes through you, the chat or the maintainer. Never run a command that prints a token, and never ask them to paste one into the chat.

    Their ChatGPT login for CI is separate from their local Codex, because CI rotates its refresh token. `<SECRET>` is their row's credential in the table. Run this yourself; they finish the sign-in in the browser it opens:

    ```bash
    ci_home="$(mktemp -d)"
    printf 'cli_auth_credentials_store = "file"\n' > "$ci_home/config.toml"
    CODEX_HOME="$ci_home" codex login
    jq '{auth_mode, refresh: (.tokens.refresh_token | length > 0)}' "$ci_home/auth.json"
    ```

    The `jq` output must be `"auth_mode": "chatgpt"` and `"refresh": true`. Then `jq -cj . "$ci_home/auth.json" | gh secret set <SECRET> -R JasonJTW/megaweave && rm -rf "$ci_home"`.

    Done when `gh secret list -R JasonJTW/megaweave` lists the secret, updated today. Tell them the maintainer sees it there too, and that CI refreshes the login itself; they only redo this step when the maintainer asks for a reseed.
13. **T3 Code**: every contributor runs the same T3 Code as the maintainer (ADR 0012): the stable release from `pingdotgg/t3code` (not nightly), version at least **0.1.13**, auto-update on. Install it if missing: macOS `brew install --cask t3-code`; Linux the `.deb` or AppImage from https://github.com/pingdotgg/t3code/releases. Version on macOS: `defaults read "$(ls -d /Applications/T3\ Code*.app | head -1)/Contents/Info" CFBundleShortVersionString`; elsewhere T3 Code's About screen. They turn on T3 Code at login (macOS: System Settings → General → Login Items; Linux: their desktop's autostart): the schedule runs only while it is open and the computer is awake.

    In the terminal, this is the hand-over: tell them to open T3 Code, add this clone as a project, start a new thread with the same harness, and type `/contribute` (Claude Code) or `$contribute` (Codex) there. Then end the session.

The rest runs only in T3 Code.

14. **Contribute thread**: there is one per contributor (ADR 0012), so settle which before going on. `list_scheduled_tasks` shows each "Megaweave contribute" task's `boundThreadId`:
    - None is bound, or all bound ones name this thread: it is this thread.
    - They name one other thread, and `t3_thread_read` finds it: that is the contribute thread. Give its link, ask them to type `/contribute` (or `$contribute`) there, and stop setup here.
    - They name several threads: ask which one to keep. When it is not this one, the same: link it and stop.
    - They name only threads that no longer exist: it is this thread.

    In the contribute thread, ask them to rename this thread "Megaweave contribute", never archive it, and use it only for contribute runs.
15. **Floor model** (`scripts/agent-models.json`): T3 runs the scheduled runs on this thread's model, so pin it here. `t3_thread_configure` (no arguments) must show their harness's `id` and `effort` from that file. Codex also needs the CLI at `minCli` or newer: `codex --version`, `codex update`, then restart T3 Code. Otherwise set it with `modelSelection` (values from `orchestrator_capabilities`) and read it back. Claude Code: `~/.claude/settings.json` has no `fallbackModel`, and `ANTHROPIC_MODEL` is unset.

    If the plan cannot run the floor model, stop setup here and tell them to contact the maintainer: no schedule on a smaller model.
16. **Permission mode**: unattended runs read issue text that anyone with write access can shape, on a machine that holds their own keys and logins, so this thread never runs with full access or bypassed permissions. They pick it in T3 Code's mode menu for this thread: Claude Code **auto** (a classifier approves each action); Codex the mode that auto-reviews escalations inside the workspace sandbox. `t3_thread_configure` with no arguments then shows `runtimeMode` `auto`; every run checks it. You cannot set it yourself.
17. **Awake**: the computer is awake at the scheduled times. A run missed while T3 Code was closed or the computer asleep is not caught up; the next one carries on.

## Schedule

The schedule is T3 Code scheduled tasks bound to this thread. Binding them here makes T3 run the scheduled runs and the PR-watch wakes in one thread, one turn at a time, so two runs never work the same claims at once. It starts paused: the first run is a trial the maintainer reads before the schedule turns on.

1. Preview the tasks. Default times are their row's Schedule in the Contributors table (someone else: 09:00, 14:00, 20:00), staggered so two contributors' runs do not claim at the same minute. Each task's prompt is exactly:

   ```
   Scheduled contribute run. First run `git fetch -q --no-write-fetch-head origin +refs/heads/main:refs/remotes/origin/main && script="$(git show refs/remotes/origin/main:.agents/skills/contribute/scripts/prepare.sh)" && bash -c "$script"`; if it exits 3, print its reason and end the run. Then read .agents/skills/contribute/RUN.md under the path it prints as `clone:` and follow it exactly.
   ```

2. Explain what happens: three runs a day (when the maintainer raises the floor model, a run updates this thread by itself); each works up to three issues at once, one subagent per issue in its own git worktree beside the clone (`<clone>-worktrees/`), opens a PR for each and watches it until it merges; the transcript in this thread is the log.
3. When "Megaweave contribute" tasks already exist (`list_scheduled_tasks`), first bring each in line with `schedule_task`: its `scheduledTaskId`, the prompt above (an older one can switch the branch of this checkout), `bindToCurrentThread: true` and `freshSession: true`, leaving `enabled` and the times alone. Go on when `list_scheduled_tasks`, called with each `scheduledTaskId` (only then does it return the prompt), shows every one bound to this thread with that prompt. For the times still missing, on their explicit yes, call `schedule_task` once per time: `title` "Megaweave contribute HH:MM", the prompt above, `schedule: {type: "fixed_time", timeOfDay: "HH:MM"}`, `bindToCurrentThread: true`, `freshSession: true`, `enabled: false`.
4. **Trial run**: ask them to send that prompt as their next message in this thread, and to tell the maintainer when it ends. End your turn.

### Turning it on and off

When they type `/contribute` (or `$contribute`) with a request to turn the schedule on, typically after the maintainer has read the trial run: do check 14 and item 3's update of the existing tasks, then `schedule_task` with each "Megaweave contribute" task's `scheduledTaskId` and `enabled: true`; report each next run time. To pause, the same with `enabled: false`.

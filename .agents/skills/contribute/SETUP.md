# Setup mode

One-time, with the contributor at the keyboard. They have done the manual steps in `CONTRIBUTING.md` (T3 Code, agent CLI, `gh auth login`, clone) and started you in a new T3 Code thread on the clone. That thread becomes their **contribute thread**: the scheduled runs and the PR-watch wakes all run in it, one at a time. Talk to them in Traditional Chinese; keep commands in English.

Work through the checks in order. For each: run the check, and when it fails, explain the fix, run it yourself when it needs no password or GUI, otherwise give them the exact command and wait. A check is done when its command shows the stated result. At the end, show the list with each check's result.

First learn two facts: the **harness** (`claude` for Claude Code, `codex` for Codex) and the **OS** (`uname`). macOS and Linux are supported; on Windows, run T3 Code with its WSL backend and use the Linux path.

## Checks

0. **Inside T3 Code**: the T3 tools `schedule_task`, `watch_pull_request` and `t3_thread_configure` are available (load them with your tool search if they are deferred). Missing: you are not running in T3 Code. Stop and tell them to install it (`CONTRIBUTING.md`), open this clone as a project, and type `/contribute` (Claude Code) or `$contribute` (Codex) in a new thread there. Every contributor runs the same T3 Code as the maintainer: the stable release from `pingdotgg/t3code` (not nightly), version at least **0.1.13**, auto-update on. Check the version in T3 Code's About screen (macOS: `defaults read "$(ls -d /Applications/T3\ Code*.app | head -1)/Contents/Info" CFBundleShortVersionString`).

1. **Clone**: `git remote get-url origin` points at `JasonJTW/megaweave`; `git submodule update --init` succeeds.
2. **Dedicated clone and thread**: tell them scheduled runs switch branches in this clone, so their own manual work belongs in another clone, and this thread is only for contribute runs (ask them to rename it "Megaweave contribute" and never archive it). `scripts/prepare.sh` skips a run when it finds uncommitted changes outside an `agent/` branch.
3. **Docker**: `docker info` succeeds. Missing: Docker Desktop from docker.com (macOS: also turn on "Start Docker Desktop when you sign in"). Give it at least 8 GB of memory (Settings → Resources).
4. **Node 22** (CI's version): `node --version` starts with `v22`. Fix with nvm (`nvm install 22 && nvm alias default 22`) or the nodejs.org installer.
5. **Dependencies and hooks**: `npm ci && npm ci --prefix client && npm ci --prefix server`; then `.git/hooks/pre-commit` and `.git/hooks/pre-push` exist (lefthook installs them).
6. **Browsers**: `cd client && npx playwright install chromium webkit` (Linux: add `--with-deps`).
7. **Local certificates**: `server/cert/localhost.{crt,key}` and `client/certificates/localhost{,-key}.pem` exist. Create them as CI does:

   ```bash
   mkdir -p server/cert client/certificates
   openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=localhost" \
     -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
     -keyout server/cert/localhost.key -out server/cert/localhost.crt
   cp server/cert/localhost.key client/certificates/localhost-key.pem
   cp server/cert/localhost.crt client/certificates/localhost.pem
   ```

8. **Tests and E2E stack**: `make test` passes (the pre-commit hook runs it; its first run starts the dev MySQL from `docker-compose.dev.yml` and imports the schema, so expect a minute). Then `make e2e-up` ends healthy, then `E2E_BUILD=1 make e2e` passes (the pre-push hook runs exactly this; expect 10+ minutes). A failure here would block every push, so fix it before scheduling.
9. **GitHub**: `gh auth status` is logged in; `gh api repos/JasonJTW/megaweave --jq .permissions.push` prints `true` (otherwise they ask the maintainer for a collaborator invite with Write and accept it); `gh auth setup-git` so `git push` uses the same login.
10. **Git identity**: `git config --global user.name` and `user.email` are set and belong to their GitHub account (`gh api user --jq '.login, .id'`). Suggest the noreply address `<id>+<login>@users.noreply.github.com`.
11. **Skills**: Codex reads this repo's `.agents/skills/`, so nothing to install. Claude Code: `claude plugin marketplace add mattpocock/skills && claude plugin install mattpocock-skills@mattpocock` (the interactive engineering skills; scheduled runs read the repo copies directly).
12. **Floor model** (`docs/agents/contributing.md`, Model floor): T3 runs the scheduled runs on this thread's model, so pin it here. `t3_thread_configure` (no arguments) must show the floor model with reasoning effort high: Claude Code `claude-opus-5-5`, Codex `gpt-6.1-sol`. Otherwise set it with `modelSelection` (values from `orchestrator_capabilities`) and read it back. Claude Code: `~/.claude/settings.json` has no `fallbackModel`, and `ANTHROPIC_MODEL` is unset. Codex: if they also seeded `CODEX_AUTH_JSON` for Codex Review, their local login must be a separate one (`docs/agents/review-workflows.md`).

    If the plan cannot run the floor model, stop setup here and tell them to contact the maintainer: no schedule on a smaller model.
13. **Permission mode**: unattended runs read issue text that anyone with write access can shape, so this thread never runs with full access or bypassed permissions. They pick it in T3 Code's mode menu for this thread: Claude Code **auto** (a classifier approves each action); Codex the mode that auto-reviews escalations inside the workspace sandbox. Confirm the mode with them; you cannot set it yourself.
14. **Always on**: T3 Code runs the schedule only while it is open and the computer is awake. They turn on T3 Code at login (macOS: System Settings → General → Login Items; Linux: their desktop's autostart) and keep the machine awake at the scheduled times. A run missed while it was closed is not caught up; the next one carries on.

## Schedule

The schedule is T3 Code scheduled tasks bound to this thread. Binding them here makes T3 run the scheduled runs and the PR-watch wakes in one thread, one turn at a time, so two runs never share the clone at once.

1. Preview the tasks. Default times (local): Claude Code 09:00, 14:00, 20:00; Codex 11:00, 16:00, 22:00; keep them apart from the other contributor's. Each task's prompt is exactly (the model id from check 12):

   ```
   Scheduled contribute run. First run `bash .agents/skills/contribute/scripts/prepare.sh`; if it exits 3, print its reason and end the run. Then read .agents/skills/contribute/SKILL.md and follow its run mode exactly. Model: <id>
   ```

2. Explain what happens: three runs a day, each picks at most one issue, opens at most one PR and watches it until it merges; the transcript in this thread is the log.
3. On their explicit yes, call `schedule_task` once per time: `title` "Megaweave contribute HH:MM", the prompt above, `schedule: {type: "fixed_time", timeOfDay: "HH:MM"}`, `bindToCurrentThread: true`, `freshSession: true`. Report each task's next run time.
4. Offer a first run now: `run_scheduled_task_now` on one task, then end your turn so it can start in this thread; read the run with them afterwards.

To pause: `list_scheduled_tasks`, then `schedule_task` with each `scheduledTaskId` and `enabled: false`.

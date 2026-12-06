# Bootstrap

A contributor pasted a one-line prompt pointing here into Claude Code or Codex on a machine that may not have this repo yet. Get them from there to the setup skill. Talk to them in Traditional Chinese; keep commands in English.

Learn the **harness** (`claude` or `codex`) and the **OS** (`uname`) first. macOS and Linux are supported; on Windows, stop and tell them to install WSL2, then start the CLI inside it and paste the prompt again.

Run each command yourself when it needs no password, browser or GUI; otherwise give them the exact command and wait. When a sandbox blocks a command (network, writes outside the workspace), ask for approval to run it; never switch to full access or bypassed permissions.

1. **git**: `git --version` works. Missing: macOS `xcode-select --install` (they click Install in the window it opens); Linux their package manager (`sudo apt install git` or the like; they run it).
2. **Clone**: propose `~/megaweave-agent`, and explain that scheduled runs switch branches in this clone, so their own manual work belongs in another one. If the directory exists and `git -C <dir> remote get-url origin` points at `JasonJTW/megaweave`, reuse it. Otherwise:

   ```bash
   git clone --recurse-submodules https://github.com/JasonJTW/megaweave.git ~/megaweave-agent
   ```

3. **Hand over**: read `<dir>/.agents/skills/contribute/SETUP.md` and do its terminal phase with them, checks 1 to 13. Your session did not start in the clone, so start every command with `cd <dir> &&`. Check 13 ends with them opening the clone in T3 Code, where setup continues.

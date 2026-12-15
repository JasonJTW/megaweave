---
name: audit
description: Fan auditor subagents out over the codebase, then file their verified findings as deduplicated, triaged GitHub issues that contributor agents can take with /contribute. Finds; never fixes.
disable-model-invocation: true
---

# Audit

An audit sweeps the codebase for bugs, security holes, performance problems and deepening opportunities, and turns what survives verification into issues. It changes no code: the output is issues, and contributor agents (`docs/agents/contributing.md`) do the fixing.

Every issue it files is **new**: no candidate reaches GitHub while it overlaps an existing issue (open or closed) or another candidate without saying why it is different. `scripts/issues.mjs` enforces that gate and makes filing idempotent; run it, don't reimplement it.

The argument, if any, narrows the audit (a lens, an area, a path). With none, run every lens below.

## 1. Snapshot

Pick a working directory outside the repo (your scratchpad), call it `<dir>`, and run:

```sh
node .agents/skills/audit/scripts/issues.mjs snapshot <dir>
```

`<dir>/known.md` lists every issue, open and closed, with the files it cites. Done when that file exists.

## 2. Dispatch auditors

One subagent per lens, in parallel. Each brief is [AUDITOR.md](AUDITOR.md) plus the lens, its scope, and the path to `known.md`.

| Lens | Scope |
| --- | --- |
| security | routes, auth, sessions, webhooks, uploads, secrets (`docs/agents/security-review.md`) |
| money flow | payments, ECPay callbacks, Lalamove dispatch, refunds, reconciliation jobs |
| posts and data | Post, Feed, Weave, comments, queue jobs, MySQL and Redis access |
| org | org membership, audience tiers, org items (ADR 0003, 0004) |
| client | `client/`: hooks, contexts, chat and socket, payment pages, accessibility |
| architecture | shallow modules and missing seams (`codebase-design` skill vocabulary) |

An auditor stopped by a usage limit keeps what it read: resume it with SendMessage once the limit lifts, rather than launching a fresh one. Done when every auditor has returned its report.

## 3. Verify

Open the cited code for every critical and high finding yourself, and keep it only if its scenario holds. For the rest, keep findings whose scenario names concrete inputs and the wrong outcome. A finding that contradicts an ADR is a decision, not a bug (step 4). Merge findings from different auditors that share one root cause.

Done when each kept finding has a scenario you'd defend in review.

## 4. Write the candidates

Write all candidates to `<dir>/issues.md`, each starting with a header line:

```
=== <key> | <label>,<label> | <conventional-commit-style title>
```

The body runs to the next header and has these sections: `## Problem` (evidence as `path:line`, plus the scenario), `## What to build` (behaviour, not code), `## Acceptance criteria` (checkboxes a contributor can turn red, then green, locally: jest, `*.db.test.ts` on real MySQL, E2E), `## Out of scope`, and `## Blocked by` (`{{key}}` for another candidate, `#n` for an existing issue, or `None`). A `{{key}}`, here or anywhere in a body, names a candidate written above it: filing goes top to bottom. The contributor picker takes only issues with an `Acceptance criteria` heading, opened by a repo collaborator.

Labels: `bug` or `enhancement`, plus one triage state (`docs/agents/triage-labels.md`):

- `ready-for-agent`: the fix needs no product decision.
- `ready-for-human`: the fix needs the maintainer, or would change an accepted ADR. Prefix the title `decide:` and list numbered questions, each with your recommended answer.
- A small product choice you made so the issue can stay `ready-for-agent` goes in the body as a line starting `Triage decision:`, so the maintainer can overturn it before an agent claims the issue.

Order the file so blockers come first: the riskier fix before the code it shares, a refactor after the fixes it touches.

Exploitable vulnerabilities are filed as public issues like the rest (the maintainer's standing choice); the report in step 7 puts them first.

## 5. Deduplicate

```sh
node .agents/skills/audit/scripts/issues.mjs check <dir>/issues.md <dir>
```

Every `!!` line is an overlap with an existing issue (`#n`) or another candidate (`{{key}}`), found by shared `path:line` citations or similar titles. Read each one (`gh issue view <n>`), then resolve it:

- **Same problem, open issue**: delete the candidate. If the audit found evidence the issue lacks, note it for a comment in step 6.
- **Same problem, closed as completed**: the fix regressed or fell short. Keep the candidate and open its Problem with `Regression of #n:` and what still fails.
- **Same problem, closed as not planned**: delete the candidate; it was rejected before. List it in the report.
- **Same problem, two candidates**: merge them into one.
- **Different problem**: keep it, and add one sentence naming `#n` (or `{{key}}`) and the difference.

A mention of the number or key in the body marks the overlap resolved (between two candidates, the lower one names the upper). `check` also flags a `{{key}}` naming no candidate above it (one you deleted, merged or moved) and an agent-ready candidate without `## Acceptance criteria`. Done when `check` exits 0.

## 6. File

```sh
node .agents/skills/audit/scripts/issues.mjs file <dir>/issues.md <dir>
```

It refreshes the snapshot and reruns the gate, so an issue opened while the auditors worked still counts; a new `!!` sends you back to step 5. Then it files the candidates top to bottom, each one created under `needs-triage`, given its blocked-by edges, released, and recorded in `<dir>/filed.json`, so no contributor agent can claim a half-filed issue. Keep `<dir>` until filing is done.

After a failure, rerun it: it resumes with the next unrecorded candidate and never edits a recorded one. If it stops on an issue it started before the failure that no longer matches its candidate, finish or close that issue by hand and record it in `filed.json`. Correct a filed issue with `gh issue edit`, not through `issues.md`.

Then post the evidence comments noted in step 5 (`gh issue comment <n>`). Done when the script has printed `Filed:` with every candidate's number and each evidence comment is posted.

## 7. Report

Tell the user, grouped by area: what was filed, the fix-first list (exploitable vulnerabilities, then data loss and money, then outages), the `ready-for-human` questions waiting on them, every `Triage decision:` you wrote, the duplicates you dropped or commented on, and the not-planned ideas you skipped.

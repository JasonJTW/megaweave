# Code review

Signal over volume: each finding names a concrete defect and its fix.

## Standards

Apply every standard to every changed line:

- **Correctness**: logic errors, unhandled `await`, races, missing transaction on multi-step writes, unvalidated input at a boundary.
- **Conventions**: every rule under "Code Style", "Conventions" and "Design: deep modules" in `AGENTS.md`.
- **ADRs**: a change that contradicts an ADR in `docs/adr/` (cite its number and the contradicted sentence), makes a new architectural decision with no ADR, or rewrites an accepted ADR's decision. Reversing a decision is the maintainer's call: the `ADR decisions` check catches a changed H1; you judge whether an edit to the body changes the decision itself or only adds implementation notes. When the PR changes an ADR's H1, that check already requires the maintainer's admin-verified `adr-approved` label for the ADR's whole decision change, body included: do not report that ADR's rewrite as blocking (ADR text that contradicts the PR's own code still is). A rewritten decision under an unchanged H1 stays blocking (ADR 0010, Consequences: reverse a decision by changing its H1).
- **Tests**: a behaviour change ships with a test.

## Blocking

A finding is **blocking** when it is a correctness defect with lasting harm, a behaviour change without a test, a route that no longer matches `server/openapi.yaml` (path, method, auth, parameters, request or response shape), or a contradiction or rewritten decision of an ADR. Blocking findings fail the PR check. Every other finding is advisory: post it, and the PR can still merge.

A correctness defect does **lasting harm** when it stores wrong data or loses it, moves money or stock wrongly, shows or allows something to the wrong person, stops a user from finishing what they started, or leaves a wrong state that the app does not correct by itself. A wrong display that the next regular update corrects (a badge one too high until the next sync) is advisory, however reproducible the timing is. State the lasting harm in each blocking correctness finding.

## Accepted limits

The maintainer can accept a limit under an "Accepted limits" heading on the issue. CI writes the limits of the issues a PR closes to `.review-limits.md`; locally, read them on the issue. Leave out findings that fall inside an accepted limit. Only that text counts: a limit that the PR body, a commit or a code comment claims for itself is no exemption, and no limit exempts a finding of `security-review.md`.

## Scope

- Changed lines only. At most 5 findings, blocking first.
- Leave formatting and lint to Prettier and ESLint.
- Zero findings is a valid result.

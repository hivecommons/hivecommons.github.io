# Runbook: the close-linked-issues automation is failing

**Close linked issues** (`.github/workflows/close-linked-issues.yml`) closes the
issues a pull request body names with a closing keyword when the PR transitions to
`closed` — the half GitHub's own linking covers only for merges to the default
branch, done here by the SHA-pinned `hivecommons/infra` reusable workflow that the
workflow's single job calls. When that call fails, the only native signal is a red
run attached to an already-merged PR, the least-watched run in the repository, so
the workflow's alert job opens (or comments on) one tracking issue titled
`close-linked-issues: automation failing`, and its recovery job closes that issue
again on the first green run on a merged PR. A job that hits its timeout also
opens the issue; a run cancelled by hand does not (the alert job is cancelled
with the run before its `if: always()` condition is evaluated), and because this
workflow is `pull_request`-triggered, `schedule-freshness` does not backstop it —
a hand-cancelled run has no tracking issue and its timeline is the only record. Use
this runbook while that tracking issue is open, or when a merged PR's linked
issues stayed open.

## Who is affected

Issues linked to merged PRs stop closing automatically and stay open after their
PR merges; nothing on the live site changes. PRs merged from forks never exercise
the automation with a writable token (GitHub grants a fork's pull_request runs a
read-only one), which is a pre-existing limitation of the reusable workflow, not
a failure this runbook triages.

## Triage

1. Open the failed run linked from the tracking issue and read the failing job's
   log: the reusable workflow is pinned by commit SHA, so the failure usually
   lives in the call, not in this repository.
2. Check the pin still resolves in `hivecommons/infra` — the reusable workflow
   exists at that SHA and still accepts the permissions this caller grants. A
   rewritten-away commit, a renamed workflow or a widened permission requirement
   fails every run of this workflow, whatever PR triggered it.
3. Fix forward: re-pin `uses:` to a resolvable `hivecommons/infra` commit in
   `.github/workflows/close-linked-issues.yml` (keeping the trailing version
   comment), or widen the caller's permissions to what the reusable workflow now
   requires.
4. Verify a fix on a new run, not a re-run: re-running the failed run reuses the
   original event's workflow file and pinned reusable-workflow commit, so it cannot
   pick up a new pin or new permissions. Merging the fix pull request starts a run of
   its own from the fixed file; confirm that run is green.
5. While the automation is broken, close the linked issues named in merged PR
   bodies by hand, so the backlog does not grow.
6. The tracking issue closes itself on the first green run on a merged PR; the
   alert job comments on it again if a later run fails, so leave it open until
   then unless the incident is closed on purpose.

## Likely causes and fixes

| Symptom | Cause | Action |
|---------|-------|--------|
| Every run fails at the reusable-workflow call | The pinned `hivecommons/infra` commit no longer resolves, or the reusable workflow was renamed or moved | Re-pin `uses:` in `.github/workflows/close-linked-issues.yml` to a resolvable commit SHA, keeping the version comment |
| The call fails with a permissions error | The reusable workflow now requires a permission the caller does not grant | Compare the reusable workflow's `permissions:` with the caller's top-level block and grant exactly what is needed |
| One run fails, later runs pass | Transient GitHub error inside the reusable workflow | Re-run the failed run; if a linked issue was skipped, close it by hand |
| The run was cancelled before the job finished | The job hit its timeout, or a person cancelled the run | A job timeout opens the tracking issue; a hand-cancelled run cancels the alert job too, so no issue opens. Either way there is no failing log: read the run's timeline for the cause, close any skipped linked issues by hand, and verify on the next merged PR's run (step 4) |
| The run never started at all ("Invalid workflow file") | The failure happened before any job ran, so no alert job could fire | Fix the workflow file; for this shape the Actions tab's failed-run list is the only signal |
| Linked issues stay open although runs are green | The PR body's closing keyword or issue number was not recognized, or the PR came from a fork (read-only token) | Check the PR body names the issue as `#<number>` next to a closing keyword; issues named by fork merges need closing by hand |

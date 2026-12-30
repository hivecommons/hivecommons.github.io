# Runbook: the CI rerun request automation is failing

**CI rerun request** (`.github/workflows/ci-rerun-request.yml`) re-runs the failed
jobs of an open pull request's red CI run when the hive asks for it with a
`hive.ci-rerun.v1` repository dispatch event, so a flaky check does not wait for a
person — the work is done by the SHA-pinned `hivecommons/infra` reusable workflow
that the workflow's single job calls. When that call fails, the only native signal
is a red run attached to the hive's dispatch event, emailed to whoever last edited
the workflow file, so the workflow's alert job opens (or comments on) one tracking
issue titled `ci-rerun-request: automation failing`, and its recovery job closes
that issue again on the first green run of the automation. Use this runbook while
that tracking issue is open, or when the hive reports it has no way to re-run a
check that keeps failing.

## Who is affected

The hive's re-run requests silently do nothing: a flaky check on an open pull
request waits for a person to re-run it by hand, and the hive's client — which only
sees that the target run did not move within its wait — records the request as
unanswered and asks a person, misattributing the cause to GitHub permissions while
the actual fault is in this repository's workflow. Nothing on the live site
changes. Requests are also deliberately ignored when the repository variable
`HIVE_CI_RERUN_REQUEST` is `off`; that is a configured stop, not a failure this
runbook triages.

## Triage

1. Open the failed run linked from the tracking issue and read the failing job's
   log: the reusable workflow is pinned by commit SHA, so the failure usually
   lives in the call, not in this repository.
2. Check the pin still resolves in `hivecommons/infra` — the reusable workflow
   exists at that SHA and still accepts the permissions this caller grants. A
   rewritten-away commit, a renamed workflow or a widened permission requirement
   fails every run of this workflow, whatever request triggered it.
3. Fix forward: re-pin `uses:` to a resolvable `hivecommons/infra` commit in
   `.github/workflows/ci-rerun-request.yml` (keeping the trailing version
   comment), or widen the permissions the caller's rerun job grants to what the
   reusable workflow now requires.
4. Verify a fix on a new run, not a re-run: re-running the failed run reuses the
   original event's workflow file and pinned reusable-workflow commit, so it cannot
   pick up a new pin or new permissions. Merge the fix pull request and let the
   hive's next request exercise it; confirm that run is green.
5. While the automation is broken, re-run a pull request's failed jobs by hand
   from its Checks tab, so a flaky check does not block the contributor.
6. The tracking issue closes itself on the first green run; the alert job comments
   on it again if a later run fails, so leave it open until then unless the
   incident is closed on purpose.

## Likely causes and fixes

| Symptom | Cause | Action |
|---------|-------|--------|
| Every run fails at the reusable-workflow call | The pinned `hivecommons/infra` commit no longer resolves, or the reusable workflow was renamed or moved | Re-pin `uses:` in `.github/workflows/ci-rerun-request.yml` to a resolvable commit SHA, keeping the version comment |
| The call fails with a permissions error | The reusable workflow now requires a permission the caller does not grant | Compare the reusable workflow's `permissions:` with the caller's rerun job and grant exactly what is needed |
| One run fails, later runs pass | Transient GitHub error inside the reusable workflow | Re-run the failed run; the hive also retries an unanswered request on its own |
| The run never started at all ("Invalid workflow file") | The failure happened before any job ran, so no alert job could fire | Fix the workflow file; for this shape the Actions tab's failed-run list is the only signal |
| The run is green, the tracking issue stays closed, but the hive still reports no re-run | The request was legitimately refused: the pull request is closed or has a newer head, the run is not a finished red `pull_request` run on that head, or it was already re-run too many times | Read the run's summary — the reusable workflow prints why it refused; nothing here is broken |
| The hive asks and no run appears at all | The repository variable `HIVE_CI_RERUN_REQUEST` is `off` | Turn it back on, or keep the stop and re-run checks by hand |

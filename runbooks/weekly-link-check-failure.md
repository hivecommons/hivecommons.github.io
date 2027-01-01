# Runbook: the weekly scheduled link check is failing

The **Link check** workflow (`.github/workflows/links.yml`) runs its full set of
gates on Mondays at 09:17 UTC.

When `build`, `gem-drift`, `links`, `test`,
`viewport` or `redirects` fails on that run, its `weekly-alert` job opens, or
comments on, the tracking issue `link check: weekly scheduled run failing`. Use this
runbook while that issue is open. A job that hits its timeout also reports there; a
scheduled run cancelled by hand does not (the alert job is cancelled with the run),
and the Link check workflow's `schedule-freshness` job reports it
instead.

The same run also includes jobs that alert elsewhere: `availability` has
[its own runbook](availability-failure.md), and so does the
[listing drift](project-listing-drift.md) job. The
[story solicitation](story-solicitation.md) job is not part of the weekly
run: it runs only on the monthly schedule and on a manual dispatch.

## Who is affected

It depends on the failed job. A broken external link or a stale adopters band is
visible to visitors now. A date-based `test` failure also turns `test` red on every
pull request until it is fixed. `gem-drift` changes nothing on the live site, but the
`build` check no longer matches what GitHub Pages deploys.

## Triage

Open the run linked from the issue's newest comment (or its body) and list what failed:

```sh
gh run view <run-id> --log-failed --repo hivecommons/hivecommons.github.io
```

| Job and message | Cause | Action |
|-----------------|-------|--------|
| `links`: `ERROR external broken` or `ERROR external soft-404` | The named page links to a URL that is gone or unreachable. `000` with `curl_failed exit N` means no complete answer arrived, and `N` is curl's exit status: `28` is a timeout (which includes a live page slower than `EXTERNAL_TIMEOUT` in `scripts/check-links.sh`), `6` a DNS failure, `7` a refused connection, `35` or `60` a TLS failure | Open the URL. If the fault is transient, re-run (below). If it moved or is gone, fix or remove the link; for a shortcut redirect, change the `MAP` in `make-redirects.sh` and run `./make-redirects.sh` |
| `links`: `ERROR internal target missing` or another internal error | A committed link or anchor points at nothing | Fix the link or restore the target |
| `links`: the adopters check names a difference from `ADOPTERS.md` | `hivecommons/hive`'s adopter list changed | Update the band and the note in `index.html` and the adopters sentence in `llms.txt` to match |
| `links`: the adopters check `could not fetch` | GitHub raw content was unreachable, or `ADOPTERS.md` moved | Re-run; if it repeats, fix the URL in `scripts/check-adopters.mjs` |
| `test`: `past the 14-day staleness bound` | The `/news/` list was not refreshed | [News refresh runbook](news-refresh-failure.md) |
| `test`: `homepage-figures` | The homepage proof figures aged out or disagree with their record | [Homepage figures runbook](homepage-figures-refresh.md) |
| `test`: `numbers-freshness` | The stories page numbers aged out | [Numbers snapshot runbook](numbers-snapshot-refresh.md) |
| `test`: `security.txt` `Expires` is too close or past | The security contact record needs rotating | Set a new `Expires` in `.well-known/security.txt`, under a year ahead |
| `gem-drift`: the pin and the Pages toolchain differ | GitHub upgraded the Pages builder | Set the `gem install github-pages --version` pin in `.github/workflows/links.yml` to the version the message names |
| `gem-drift`: `could not read the Pages toolchain versions` | <https://pages.github.com/versions.json> was unreachable | Re-run |
| `build`, `viewport` or `redirects` | A runner, dependency or browser change, or a defect already on `main` | Reproduce with the command in the failed step, then fix forward or [roll back](release-rollback.md) |

## Re-run and close

For a fault outside this repository (an external site or GitHub was down), re-run the
failed jobs of the scheduled run itself:

```sh
gh run rerun <run-id> --failed --repo hivecommons/hivecommons.github.io
```

A re-run keeps the scheduled event, so a green one closes the tracking issue. It also
keeps the original commit, so it cannot pick up a fix merged since.

To check a merged fix before next Monday, dispatch a new run:
`gh workflow run links.yml --repo hivecommons/hivecommons.github.io`. A dispatched
run also runs the availability probe and rewrites the story solicitation board, and it
never closes the tracking issue: close it by hand once the dispatched jobs above are
green, or leave it for the next scheduled run to close.

Pushes to `main` may show a red `schedule-freshness` job meanwhile; see
[its section of the availability runbook](availability-failure.md#the-schedule-freshness-job-is-red).

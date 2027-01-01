# Runbook: the News refresh is failing or the /news/ list is stale

**News refresh** (`.github/workflows/news.yml`) regenerates the releases list on
`/news/` and its Atom feed (`news/feed.xml`) weekly (cron `31 7 * * 1`) and on
manual dispatch, and opens or updates a
pull request on the `news/refresh` branch. The list is current only once a person
merges that pull request. A failed scheduled run opens, or comments on, the
tracking issue `news refresh: weekly scheduled run failing`, and the next green
scheduled run closes it. A failed manual dispatch opens nothing. A refresh that hits
its job timeout also opens the issue; a scheduled run cancelled by hand opens none
(the alert job is cancelled with the run), and the Link check workflow's `schedule-freshness`
job reports it instead.

## Who is affected

Visitors to `/news/` see an old releases list. Once the committed list is more than
14 days old, `scripts/news-releases.test.mjs` fails, so the `test` job is red on
every pull request, including ones that never touch the page.

## Detect

- `gh run list --workflow news.yml --limit 5 --repo hivecommons/hivecommons.github.io`
- `gh pr list --head news/refresh --state all --repo hivecommons/hivecommons.github.io`
- The `data-generated-at` value in `news/index.html` is the committed list's age.
- The `schedule-freshness` job is red on a push to `main` and names `news.yml`.
- The `test` job fails with `past the 14-day staleness bound`.

## Merge a waiting refresh pull request

GitHub starts no checks for a pull request opened or updated with the workflow's
own token. Close and reopen the pull request, wait for the checks, then merge it.

## Fix a failed run

Read the failed step's log, then match it:

| Failed step and message | Cause | Action |
|-------------------------|-------|--------|
| Regenerate: `failed with HTTP 403` or `429` | GitHub API rate limit | Wait for the limit to reset, then dispatch again |
| Regenerate: `failed with HTTP 5xx` | GitHub API error | Check <https://www.githubstatus.com/>, then dispatch again |
| Regenerate: `GET <path> failed:` then a network code (such as `ENOTFOUND` or `ECONNRESET`) or a JSON parse error | The API could not be reached, or its response could not be read | Check <https://www.githubstatus.com/>, then dispatch again |
| Regenerate: `expected exactly one` marker | A hand edit removed or doubled a `news-releases` marker in `news/index.html` | Restore the pair of markers in a pull request |
| Open or update: `not permitted to create or approve pull requests` | The Actions setting that lets workflows create pull requests is off | An admin turns it on, or a person opens the pull request from `news/refresh` by hand |
| Open or update: `Resource not accessible by integration` | The job's token lacks a permission | Compare the `permissions:` block in `news.yml` with the failing call |

To dispatch again:
`gh workflow run news.yml --repo hivecommons/hivecommons.github.io`.
A dispatched run does not count as a scheduled one, so `schedule-freshness` stays
red until the next scheduled run goes green.

## Refresh by hand

When the workflow cannot be repaired before the 14-day bound:

```sh
git switch -c news/manual-refresh origin/main
GH_TOKEN="$(gh auth token)" node scripts/update-news.mjs
node --test scripts/news-releases.test.mjs
git commit -s -m "docs: refresh the /news/ releases list" news/index.html news/feed.xml
```

Push the branch and open a pull request against `main`.

## A wrong entry is published

Hand edits between the markers are overwritten by the next refresh. Fix
`scripts/update-news.mjs`, regenerate as above and merge both together. If the
entry must come down at once, revert the refresh commit (see the
[rollback runbook](release-rollback.md)) and close any open `news/refresh` pull
request until the generator is fixed.

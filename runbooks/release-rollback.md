# Runbook: rolling back a bad hivecommons.dev deploy

GitHub Pages publishes directly from the configured branch on every push to
`main` — there is no staging environment or review gate between a merged commit
and the live `hivecommons.dev` domain. Treat any push to `main` as an immediate
production deploy. However, the **Link check** workflow (`.github/workflows/links.yml`) runs on pull requests and on push to `main`, with jobs `build`, `links`, `test`, and `redirects` that run the same Jekyll build GitHub Pages performs and validate links, redirects, and page markup before any change reaches production. A push run also carries the `viewport` rendered-layout gate and the `schedule-freshness` job, which checks that the repository's cron-triggered workflows are enabled and running — a red `schedule-freshness` job reports the state of those workflows, not the pushed content (see Detect below). The workflow's separate `availability` job probes the live site on a 6-hour schedule and on manual dispatch, but not on PRs or pushes. The full link check also runs on Mondays at 09:17 UTC.

## Who is affected

`hivecommons.dev` is the public landing page and link hub for the project:

- Anyone following a shortcut redirect (`/docs`, `/code`, `/discord`, `/join`,
  etc.) from external links, social posts, or `llms.txt`.
- Search engines and LLM crawlers consuming `sitemap.xml` / `llms.txt`.
- The custom domain itself, which depends on `CNAME` staying present and
  correct — GitHub disables the custom domain if `CNAME` is missing or wrong
  on the served branch.

A bad push can silently 404 a redirect, break the custom domain, or ship
broken HTML/CSS to every visitor, so treat any of these as user-impacting.

## Detect

- First, check the latest **Link check** run on `main`: visit the
  [Actions](https://github.com/hivecommons/hivecommons.github.io/actions/workflows/links.yml)
  tab, filter to `main` branch, or run
  `gh run list --workflow links.yml --branch main --event push --limit 1 --repo hivecommons/hivecommons.github.io`.
  `--event push` keeps the 6-hourly scheduled probe runs, which also land on `main` and skip the gate jobs, out of this check.
  An open `ci: push run on main failing` issue means the last push run was red.
  If the latest run failed, read which of its jobs is red before anything else:
  the `links`, `test`, `redirects`, `build` and `viewport` jobs are the content
  gates, and a red one there already pinpointed the broken link, anchor,
  redirect, or markup — use the error output to guide the fix. A red `build` job
  there means either the Jekyll build itself errored (so the commit never deployed and the live site is
  still serving the last successful build: fix or revert the Jekyll error and the site
  picks the change up on the next green push) or the build succeeded but
  `scripts/check-build-output.sh` found a published artifact missing or empty from
  `_site/` — the commit would deploy an incomplete site, so fix or revert before
  merging. A red `schedule-freshness` job is a different failure mode: it reports
  whether the repository's cron-triggered workflows (`links.yml`, `scorecard.yml`,
  `news.yml`, `osv-lockfile-scan.yml`) are enabled, fresh and green — the state
  of those runs, not the pushed content — so every content gate can pass while
  the run stays red.
  Do not hunt for content breakage or revert again: follow
  [its section of the availability runbook](availability-failure.md#the-schedule-freshness-job-is-red),
  and note the job stays red until the next green scheduled run even when the
  deploy is good — a red push run after a revert is not by itself evidence
  the fix missed; the `curl` checks below decide that. If the run passed, the breakage is
  likely a live-only issue (e.g. a content deploy race, CDN cache, or Pages build
  delay). **Note: the `availability` job did not run on that push** (it only runs
  every 6 hours or via manual dispatch). Trigger a fresh live-site probe with
  `gh workflow run links.yml --repo hivecommons/hivecommons.github.io` (or the Actions
  "Run workflow" button) before concluding that the probe passed and the live site is up.
- `curl -sI https://hivecommons.dev/` — confirm a `200` and that the response
  isn't GitHub's default Pages "there isn't a GitHub Pages site here" error.
- `curl -s https://hivecommons.dev/<redirect>/ | grep -o '<meta http-equiv="refresh"[^>]*>'`
  for each shortcut in `make-redirects.sh`'s `MAP`, and confirm the printed
  `url=` matches that shortcut's `MAP` url. Keep the trailing slash: without it
  GitHub Pages answers `301` even on a healthy site. Do not use `curl -I`: the
  redirect is a meta refresh in the page body, which a HEAD request never shows.
  For example, `/discord/` should print
  `<meta http-equiv="refresh" content="0; url=https://discord.gg/kQbCKGySvp">`.
- Compare the live `CNAME` file content against `hivecommons.dev` — a missing
  or altered `CNAME` drops the custom domain back to the default
  `*.github.io` host.
- Check the repo's Pages build status under Settings → Pages, or
  `gh api repos/hivecommons/hivecommons.github.io/pages/builds/latest`, for a
  failed build.

## Contain / fix forward

The fix is always a revert or forward-fix pull request — there is no
separate "bad artifact" to deprecate or unpublish. Your revert PR will also
trigger the Link check workflow to validate the fix before it merges:

1. Identify the breaking commit: `git log --oneline -- <affected path>`.
2. Revert it on a branch and open a pull request against `main`
   (`git switch -c revert-<sha> origin/main && git revert -s <sha>`), or push a
   forward fix the same way if the revert itself would reintroduce a problem.
   `main` requires the `links`, `test`, `redirects`, `build` and `viewport`
   checks, so a commit pushed straight to it is rejected. Merge once they pass.
   If `test` fails only on a date-based staleness gate (News list, homepage
   figures, numbers snapshot), add that refresh to the same pull request
   ([News](news-refresh-failure.md), [homepage](homepage-figures-refresh.md),
   [numbers](numbers-snapshot-refresh.md)).
3. If the regression came from `make-redirects.sh`, do not hand-edit the
   generated `index.html` redirect files — fix the `MAP` in the script and
   re-run `./make-redirects.sh`, per `README.md`, since a future script run
   silently overwrites hand edits.
4. If `sitemap.xml` is out of sync with a new or removed top-level page,
   update it in the same fix — `README.md` calls this out as an easy miss.

## After

- Re-run the `curl` checks above against `https://hivecommons.dev/` and each
  `https://hivecommons.dev/<redirect>/` (trailing slash, GET, comparing the
  printed refresh `url=` with the `MAP`) to confirm the fix is live (Pages publishes are usually fast
  but not instant; allow a minute and retry).
- Confirm `CNAME` still reads `hivecommons.dev` and the custom domain has not
  been disabled (Settings → Pages will show an enforcement/DNS warning if so).
- Note the incident in the PR/issue that tracked the fix so future readers can
  find the rollback steps that were actually used.

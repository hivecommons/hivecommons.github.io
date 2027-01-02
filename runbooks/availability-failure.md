# Runbook: the live-site availability probe is failing

The **Link check** workflow (`.github/workflows/links.yml`) runs its `availability`
job on a 6-hour schedule and on manual dispatch. It requests the live homepage,
`/stories/`, the `/projects/` and `/integrations/` catalog pages, `/accessibility/`, `/news/`, its Atom feed `/news/feed.xml`, `/talks/`, `/agenda/`, every shortcut
redirect page the committed tree defines — `/calendar/`, `/code/`, `/discord/`, `/doc/`,
`/docs/`, `/github/`, `/join/`, `/join_us/`, `/joinus/`, `/meet/`, `/twitch/`, `/tv/`,
`/youtube/`, each derived from the checkout so a shortcut added to or removed from
the `MAP` in `make-redirects.sh` cannot leave the probe list stale (#648) —
`/llms.txt`, `/sitemap.xml`, `/robots.txt`, `/.well-known/security.txt`, `/404.html`,
the software-factory project site (/software-factory/) and the benchmarks project site
(/benchmarks/) over HTTPS and fails unless every one returns HTTP 200 — and, because a
parked domain or a placeholder page also answers 200, unless the served bytes are the
site's: the homepage must carry the `<title>` of the committed `index.html`, the Atom
feed must carry its `<feed xmlns="http://www.w3.org/2005/Atom"` root element, and every
probed page but the 404 page must not match the soft-404 pattern `scripts/check-links.sh`
applies to external links. The job also fetches the homepage's rendering assets — the
stylesheet the committed `index.html` links and the self-hosted fonts that stylesheet
references, both derived from the checkout — and fails unless each returns HTTP 200 with
a non-empty body that is not an error page, so a 404'd or replaced asset on the deployed
origin cannot pass every scheduled check while the site renders unstyled (#484). The job
also asks YouTube's oEmbed endpoint about every featured video the committed surfaces name
— the youtube-nocookie.com iframes in the homepage's Hive in practice section and every
youtube.com/watch link the committed pages and `llms.txt` publish (the homepage's "Prefer
to watch? See how Hive works" overview is watch-link-only, #659) — because the embed and
watch endpoints themselves answer HTTP 200 with an error player for a video that was
deleted or made private — only oEmbed, 200 for an available video and 400 for a nonexistent
one, can see a removed talk or overview video (#510, #659). The job also probes each
shortcut redirect's destination — the external URL the committed redirect page's
meta-refresh sends visitors to (the docs site,
the GitHub org, the Discord invite, the Google Group, the meeting invite and calendar),
derived from the checkout so a retargeted shortcut cannot rot the list — and fails unless
that destination answers one of the statuses the workflow's per-destination allowlist
(`DEST_STATUS_ALLOW` in the availability job) declares for it, so an expired Discord invite
or a renamed YouTube channel shows red within one 6-hour probe instead of waiting for the
full link-rot check (#487). Every request is also timed: the job records how long each
page, asset and featured video answer took, fails any page or rendering asset that returns 200
slower than a 10-second slow-origin threshold — a degraded origin that is slow but alive now shows red
in the run history instead of waiting to cross the 30-second timeout and become an outage —
and reports with a warning annotation when a 200 arrived only after curl retried past a
transient fault, so an intermittent fault leaves a trace even on a green run (#518). A page
or rendering asset that takes 3 seconds or more warns without failing, and every run,
green or red, writes its median and slowest response to the run's job summary and keeps
the individual durations as a `probe-latency` artifact for 90 days, so an origin slowing
down below the 10-second threshold is visible before it fails (#636). The job
also fetches the insecure origin `http://hivecommons.dev/` and fails unless it answers
with a 301/308 redirect to the https site — the answer Pages gives while the repository's
"Enforce HTTPS" setting is on; with it off, the insecure origin serves the site over
plain HTTP to any visitor arriving on the insecure scheme and nothing else would notice
(#502). The job also requests one guaranteed-nonexistent path (`404-probe-nonexistent`,
a fixed string absent from the tree) and fails unless it answers exactly HTTP 404 with
the custom error page's body — the soft-404 pattern `scripts/check-links.sh` applies —
because every other request is a valid path plus `/404.html` itself, and a direct fetch
of `/404.html` is served with HTTP 200 like any file: it proves the error page was
deployed, not that unknown paths map to it, so a build or serving change that stops
routing unknown paths to the custom page — or answers 200 on them instead — would leave
every scheduled check green while visitors following a stale external link or a typo get
the generic platform error page with no path back to the site (#616). The apex
`https://hivecommons.dev/` is the site's only supported address: the
`www` hostname is retired (#566), so the job does not probe it. The job
also checks the deployment itself is current
(issue #442): it fails when the newest `github-pages` deployment failed, is stuck,
or is stalled behind `main` — the failure shape where the site keeps serving the
last successful build with every content marker intact. The job also checks the
custom domain's TLS certificate (issue #497): GitHub renews the Pages certificate
for `hivecommons.dev` roughly monthly, and a renewal that stalls would pass every
check above until the certificate is invalid and visitors get browser errors — so
the job reads the served certificate's expiry and fails when fewer than 14 days of
validity remain, while the site is still up. The read also requires the served
certificate to cover `hivecommons.dev` (issue #566): when a hostname's certificate
lapses the Pages edge serves the `*.github.io` certificate instead, which is reported
as the unprovisioned shape rather than read as the apex's remaining lifetime. The same deploy check
covers the sibling Pages project repos that serve the two project sites (issue
#511): each sibling's newest `github-pages` deployment must have succeeded and be
current against that sibling's own `main`, so a stalled sibling build serving the
homepage hero's stale iframe content fails the job the same way. The job also
bounds the software-factory document's size: the homepage's opening section
embeds the software-factory project site (/software-factory/) as an iframe,
that document is the front door's dominant first-load cost, and the sibling
repo deploys it with a
copy-and-push that no pull request here reviews — so the probe fails when the
served document exceeds the byte allowance the repository's first-load budget
pins for it in `scripts/viewport-layout_weight.mjs` (#633), the live-side
half of the budget the viewport job's hermetic measurement enforces on this
repository's own bytes. The job also
probes the front-door origins outside the apex — the origins the committed pages
and `llms.txt` send visitors to that this repository does not serve, each mapped
with a tier in [the web-origin map](web-origins.md): the hosted-Hive app behind
the primary "Request a Hive →" CTA, the docs site, spektacular.dev and dibs — and
fails unless each front-door row's probe URL answers HTTP 200 within 10 seconds
over valid TLS, the body contains the expected marker and the certificate covers
the origin's hostname and has at least 14 days left — a served `*.github.io`
fallback certificate is named as the unprovisioned shape rather than read as the
origin's remaining lifetime (#672), the same coverage read the apex certificate
check applies (#566) — and applies the same HTTP 200, 10-second and marker rules
to each **deep probe** the row names, a linked page beyond the probe URL (#674).
Each front-door failure's `::error::` line names the owning repository the map's
Served from column declares (`served by owner/repo`), so the triage row's relay
step below has a machine-derived target (#692). The 6-hourly probe catches outages, wrong pages and expiring
certificates on the main conversion path (#508, #623, #647). Use this runbook
when the job is red and no recent deploy explains it. For a bad commit, use the
[rollback runbook](release-rollback.md).

The job also probes the live agenda doc — the Google Doc behind `/agenda/`'s primary
call to action, which the destination probe above cannot reach because `/agenda/` is a
content page, not a shortcut redirect — in its anonymous preview form, and fails unless
it answers HTTP 200 with the document's title in the body: a live, link-shared doc
answers 200, a deleted doc or a broken document id answers 404, and a sharing change
that still answers 200 serves a permission page without the title. The doc URL is
derived from the committed `agenda/index.html` and pinned in the job, so a retargeted
call to action fails the gate rather than silently retargeting the probe (#642).

## Who is affected

Every visitor to `https://hivecommons.dev/`, plus anyone following a shortcut redirect
or an LLM crawler reading `llms.txt`. A failure that persists across two consecutive
probe runs (about 12 hours) should be treated as an outage, not a blip.

## Triage

A failed scheduled probe opens (or comments on) one open issue titled
`availability: live-site probe failing`, via the workflow's `availability-alert` job,
which runs only on scheduled runs. Start there: its body and comments link each
failed run, so the number of comments shows how many probe intervals have failed.
Manual re-runs do not add to it. A probe
that hits its job timeout also reports here; a scheduled run cancelled at the run
level (by hand in the Actions UI, `gh run cancel`, or a concurrency group) opens no
tracking issue because GitHub cancels the alert job with the run before its
`if: always()` condition is evaluated — `schedule-freshness` reports that unmeasured
interval on the next push to `main` instead.

The alert issue closes itself: on the first green scheduled probe after a failure,
the workflow's `availability-recovered` job comments the recovering run on the open
issue and closes it, so an open issue means the outage is still in progress (or was
when the last probe ran). A human re-opening the issue after such an automatic close
means the probe is flapping — treat the interleaved green and red runs as one
incident, not two.

1. Read the failing step's log: each `::error::` line names a URL and its HTTP status
   (or, for a 200 with wrong content, the body check that failed), and the final
   `N of M probed pages, rendering assets, featured videos, shortcut destinations,
   the live agenda doc, the insecure-origin redirect and the unknown-path 404
   mapping` line tells one path
   (or asset, or video, or destination) from every path directly.
   A connection or TLS error (`HTTP 000`) points at DNS, certificate or network; a
   `404` on one path points at content; a `404` or other error on every path points
   at Pages or the custom domain.
   A slow-origin error means the URL answered 200 but slower than the 10-second
   threshold; a `::warning::` annotation means the URL answered 200 only after curl
   retried past a transient fault — treat warnings that recur on the same URL across
   runs as degradation, not noise (#518). A latency `::warning::` means a page or asset
   took 3 seconds or more but stayed under the failure threshold. To see whether the
   origin is getting slower, compare the job summaries of earlier runs, or download a
   run's durations with
   `gh run download <run-id> --repo hivecommons/hivecommons.github.io --pattern 'probe-latency-*'`
   (kept for 90 days, #636).
2. Re-run the probe to rule out a transient fault:
   `gh workflow run links.yml --repo hivecommons/hivecommons.github.io`
3. Check the site directly:
   - `curl -sI https://hivecommons.dev/` and `curl -sI https://hivecommons.dev/404.html`
   - `curl -sI https://hivecommons.github.io/` (the default Pages host) — if this
     works while the custom domain does not, the fault is DNS, certificate or `CNAME`.
4. Check platform status at <https://www.githubstatus.com/> for a Pages incident.

## Likely causes and fixes

| Symptom | Cause | Action |
|---------|-------|--------|
| All paths fail, default `*.github.io` host also fails | GitHub Pages incident or failed Pages build | Check `gh api repos/hivecommons/hivecommons.github.io/pages/builds/latest`; wait for GitHub, or push a forward fix if the build error is ours |
| Custom domain fails, default host works | `CNAME` missing or altered, DNS change, or expired/unprovisioned certificate | Confirm `CNAME` reads `hivecommons.dev`; review Settings → Pages for DNS or HTTPS warnings; re-save the custom domain to re-trigger certificate provisioning |
| Certificate check fails: the apex certificate has fewer than 14 days of validity left (or is already expired), or the check reports `hivecommons.dev` is served a certificate that does not cover it (the `*.github.io` fallback, #566) | GitHub's automatic renewal of the Pages certificate for the custom domain has stalled or failed (#497) | Review Settings → Pages for DNS or HTTPS warnings; confirm the custom domain's DNS records still point at Pages; re-save the custom domain to re-trigger certificate provisioning — the site stays up until the certificate actually expires, so act before it does |
| One or two paths return 404 | Redirect page or top-level page removed or renamed | Fix the `MAP` in `make-redirects.sh` and re-run `./make-redirects.sh`; do not hand-edit generated redirect pages |
| A shortcut redirect page's own URL returns 404 or wrong content while every other probed page stays 200 and the shortcut's destination probe stays green | The shortcut was removed or renamed in the `MAP` without keeping the old path as an alias — every external mention of the old URL (talk slides, calendar invites, emails) now 404s — or the deployed build dropped the page (#648) | Confirm the committed page exists (`scripts/check-redirects.sh` verifies the `MAP` and the committed pages agree); if the shortcut was renamed, re-add the old path as a `MAP` entry pointing at the same target so the old URL keeps resolving, and re-run `./make-redirects.sh`; if the committed page is present but the live origin 404s, check the newest `github-pages` deployment (the deploy-check row above) and re-deploy, or use the [rollback runbook](release-rollback.md) |
| Only the software-factory project site (/software-factory/) fails | That path is served by the sibling `hivecommons/software-factory` Pages repo, not this one | Triage in that repo's Pages settings and latest build; nothing here can fix it |
| Only the benchmarks project site (/benchmarks/) fails | That path is served by the sibling `hivecommons/benchmarks` Pages repo, not this one | Triage in that repo's Pages settings and latest build; nothing here can fix it |
| The software-factory document exceeds its pinned size allowance: the probe reports a 200 whose byte count is over the front door's first-load budget's allowance | The sibling repo grew the document the homepage's opening section embeds — its copy-and-push deploy path carries no pull request or checks, so the growth lands on the live domain unreviewed (#633) | Read the served size (`curl -s https://hivecommons.dev/software-factory/ \| wc -c`) and the sibling repo's latest push; the fix belongs in `hivecommons/software-factory` — nothing here can shrink the document. If the growth is legitimate, raise `SIBLING_IFRAME_BUDGET_BYTES` in `scripts/viewport-layout_weight.mjs` deliberately and keep the total first-load budget honest |
| A path returns 5xx or times out intermittently | Pages/CDN degradation | Re-run after a few minutes; escalate only if it persists |
| Pages answer 200 but the run fails the slow-origin threshold: one or more URLs answered in more than 10 seconds | Pages/CDN degradation — the origin is alive but slow, invisible to a status-only probe until it crosses the 30-second timeout (#518) | Compare the run's job summary and `probe-latency` artifact with earlier runs (#636) to tell a sudden fault from a gradual slowdown; check <https://www.githubstatus.com/> for a Pages incident; escalate only if it persists across consecutive runs |
| Deploy check fails: the newest `github-pages` deployment is failed or errored, stuck pending, or stalled behind `main` past the 48-hour window | A Pages build failed after a merge (the site keeps serving the last successful build), or the deployment pipeline stopped picking up pushes to `main` (#442) | Read the deployment and its build: `gh api repos/hivecommons/hivecommons.github.io/pages/builds/latest` (its `status` and `commit`); re-run the failed build from the repository's Pages settings or by pushing; for a commit whose build is genuinely broken, fix forward or use the [rollback runbook](release-rollback.md) |
| Deploy check fails with `could not compare the deployed commit`, for this site or a sibling | The GitHub compare API call failed (a rate limit, a 5xx or a network error), so whether the deployment is current is unknown (#596); it is not evidence of a bad deployment | Read the API error in parentheses and check <https://www.githubstatus.com/>; re-run the failed job, and treat the deployment as suspect only if the re-run reports one of the deploy-check rows here |
| Sibling deploy check fails: a project site's newest `github-pages` deployment is failed or errored, stuck pending, or stalled behind that sibling repo's `main` past the 48-hour window while its path keeps answering 200 | The sibling Pages repo's build failed after a merge there, or its deployment pipeline stopped picking up its pushes (#511): the path keeps serving that repo's last successful build, so the homepage hero's iframe shows stale content while every probe stays green | Read the sibling's deployment named in the error (its `::error::` line starts with the `owner/repo`) and its build: `gh api repos/hivecommons/software-factory/pages/builds/latest` (or the `hivecommons/benchmarks` equivalent); re-run the failed build from that repo's Pages settings or by pushing there; nothing in this repository can fix it |
| 200 with wrong content: the homepage fails its `<title>` check, the Atom feed lacks its `<feed>` root element, or a page fails the soft-404 check | The custom domain lapsed and is parked, or a serving-layer misconfiguration publishes placeholder or error HTML with a 200 status | `curl -s` the URL the error names and compare the body with the committed file (`index.html`, `news/feed.xml`); confirm `CNAME` and the Pages custom-domain state; if a deploy published wrong content, use the [rollback runbook](release-rollback.md) |
| A rendering asset fails: the stylesheet or a self-hosted font returns 404, an empty body, or (stylesheet) a soft-404 body while every probed page stays 200 | The deployed build dropped or replaced a rendering asset (#484) — a Pages build or serving difference between the committed tree and the live origin, which the page probes' HTML markers cannot see | `curl -sI https://hivecommons.dev/style.css` and the fonts under `assets/fonts/`; compare the served bytes with the committed file; check the newest `github-pages` deployment (the deploy-check row above) and re-deploy, or use the [rollback runbook](release-rollback.md) |
| A featured talk or watch-linked video is unavailable: the oEmbed probe returns a non-200 for a YouTube video id while every page and rendering-asset probe stays 200 | The video was deleted or made private on YouTube — the embed and watch endpoints still answer HTTP 200 with an error player, so only oEmbed sees it (#510, #659) | Not a Pages problem: the page serves fine and a redeploy fixes nothing. The video's owner (the talk's speaker or the channel that published it) must restore the video or provide a replacement; if it is gone for good, replace the embed or watch link in `index.html` (a watch link may also be published in `llms.txt`) and update `scripts/featured-video.test.mjs` and the derived video-id pin in `scripts/availability-probes-assets.test.mjs` |
| A shortcut destination fails: the probe names an external URL (a shortcut redirect's meta-refresh target) that answered a status its `DEST_STATUS_ALLOW` entry does not declare — an expired Discord invite answering 404, a renamed YouTube or Twitch channel — while every probed page on this site stays 200 | The external service the shortcut points at is gone, moved or answering differently — not this repo's Pages deploy (#487) | Not a Pages problem: the redirect page itself serves fine. curl the named URL: if the service moved or the invite expired, update the `MAP` in `make-redirects.sh` and re-run `./make-redirects.sh`; if the service legitimately answers a new status to a plain curl, widen its `DEST_STATUS_ALLOW` entry in the availability job with the reason |
| The live agenda doc fails: the Google Doc behind `/agenda/`'s primary call to action answers a status other than 200, or 200 without the document's title marker, while every probed page on this site stays 200 | The doc was deleted, its sharing was changed, it was renamed, or the call to action was retargeted to a new document id without updating the pins — not this repo's Pages deploy (#642) | Not a Pages problem: the `/agenda/` page serves fine and a redeploy fixes nothing. Open the doc from the page's button: if the doc moved to a new document id, update the link on `agenda/index.html`, the `LIVEDOC_URL` pin in the availability job and the `LIVE_DOC_URL` pin in `scripts/agenda-archive.test.mjs` together; if it was renamed, update `LIVEDOC_TITLE_MARKER` in the availability job; if its sharing was changed, restore link access in the doc's Share settings |
| The insecure origin `http://hivecommons.dev/` fails: it answers 200 over plain HTTP instead of a 301/308, or redirects to another http URL | The repository's Pages "Enforce HTTPS" setting is off (#502) — a repo-admin toggle GitHub can also leave unset when the custom-domain certificate has problems (#496/#497) | A repository admin turns it on in Settings → Pages (Enforce HTTPS); if GitHub refuses because the certificate is not provisioned, re-save the custom domain to re-trigger provisioning (see the custom-domain row above) and re-enable enforcement after it |
| The unknown-path 404 mapping fails: the nonexistent path the probe requests (`404-probe-nonexistent`) answers a status other than 404, or 404 without the custom error page's body, while every valid path stays green | The Pages build or serving layer stopped routing unknown paths to the custom 404 page — a `_config.yml`/permalink change, a build where `404.html` landed at the wrong depth, or a Pages platform behavior change (#616) | curl the probe's nonexistent path on the live origin for its status and body, and compare the body with the committed `404.html`; check `_config.yml` and the newest `github-pages` deployment (the deploy-check row above) for a change that moved or dropped the error page, and re-deploy or use the [rollback runbook](release-rollback.md); if unknown paths answer 200, treat typo'd and stale URLs as indexable duplicates and fix forward |
| A front-door origin fails: `scripts/web-origins.mjs` reports a non-200 response, a slow probe, a missing body marker, a TLS failure, or a served certificate that does not cover the origin's hostname (the `*.github.io` fallback, #672) — including on a **deep probe**, one of the origin's linked pages named in the map's Deep probes column (#674) | A sibling service may be down, serving the wrong page or using a changed title after a redesign; a slow deep probe means the origin serves that page degenerately (the docs contributor-relay page answered 200 in ~14 s, 2.4 MB uncached, #674/#606) while its root stays fast; for the coverage shape, the owning repo's Pages custom-domain certificate has lapsed or was never provisioned (#566's shape, outside the apex) | Find the owner and probe URL in [the web-origin map](web-origins.md) — the probe's `::error::` line already names the owning repository (`served by owner/repo`, #692), so the relay target does not depend on re-reading the map. For a missing marker, compare the raw response from `curl -fsSL "$probe_url"` with the owning repository's published page. Update the marker only after confirming an intentional change. A slow deep probe is a serving defect in the origin's own repository (a huge uncached page), not something this repo can fix: report it to the owning repository, and keep the probe — it goes green when the page is fixed. Report unexpected content, hosting, DNS or certificate failures to the owner; for a certificate that does not cover the hostname, the owning repo's maintainer re-saves that repo's custom domain in its Settings → Pages to re-trigger certificate provisioning, the recovery the apex certificate row above describes. Before triage is complete, open an issue in the owning repository the error line names and link it in a comment on this tracking issue (#692): this repository cannot fix the origin, the tracking issue closes itself on the first green probe — which would erase any evidence the owner was ever told — and the linked upstream issue both leaves that trail and puts the incident in the owner's own tracker, where the fix can happen. If the origin moved or retired, update its row, the homepage JSON-LD and `llms.txt` together |
| The probe URL list no longer matches the site | A probed page was intentionally removed | Update the list in the `availability` job and keep `scripts/availability-probes.test.mjs` passing; never drop a probe just to turn the job green |

## The `schedule-freshness` job is red

A red probe needs a probe that ran. When the schedule itself has stopped, nothing
above fires: no red run, no issue. The Link check workflow's `schedule-freshness` job
covers that case. On pushes to `main` it runs `node scripts/schedule-freshness.mjs`,
which fails when a workflow with a `schedule:` trigger (`links.yml`, `scorecard.yml`,
`news.yml`, `osv-lockfile-scan.yml`) is not `active`, when its latest scheduled run
is older than twice its shortest cron cadence, or when that run concluded in
failure or was cancelled — a workflow that fires on cadence but fails every week
stays active and fresh, and a
run cancelled at the run level leaves the interval unmeasured with no tracking issue
opened, so either conclusion is a freshness problem too. A `cancelled` run can also
be a job that hit its timeout, which its alert job has already reported; the gate
reports it either way, since it cannot tell the two apart from the run's conclusion.
Each `::error::` line names the workflow and either its state
or the time, URL and conclusion of its last scheduled run. A workflow younger than
twice its shortest cron cadence whose cron has not fired yet is tolerated (the
cold-start allowance), so a newly landed schedule — the weekly
`osv-lockfile-scan.yml` is the current one — is not reported before its first
cron run; the recovery steps below will find no scheduled run for it until then.

1. `disabled_inactivity`: GitHub disables a public repository's scheduled workflows after
   60 days without repository activity. `disabled_manually`: someone disabled it in the
   Actions tab. Either way, re-enable it with the command the error prints, for example
   `gh workflow enable links.yml --repo hivecommons/hivecommons.github.io`.
2. Then run the probe straight away rather than waiting for the next cron:
   `gh workflow run links.yml --repo hivecommons/hivecommons.github.io`, and read its
   result with the triage steps above. A dispatched run does not count as a scheduled
   one, so the job stays red until the next cron has fired; re-run it after that.
3. Active but stale: check <https://www.githubstatus.com/> for an Actions incident
   delaying schedules, and the workflow's run list for scheduled runs that were queued
   and never started. If the cron was changed on purpose, the limit follows it.
4. Active, fresh, but concluded in failure or `cancelled`: the schedule fires and
   the run did not pass. For a failed or timed-out run, open the tracking issue the
   workflow's alert job holds open (`availability: live-site probe failing`,
   `link check: weekly scheduled run failing`, `scorecard: weekly scheduled run
   failing`, `news refresh: weekly scheduled run failing` or `scheduled jobs:
   listing drift or story solicitation failing`), read that failed run's log, and
   fix forward. The `osv-lockfile-scan.yml` schedule is the exception: it has no
   alert job and holds no tracking issue, so a failed weekly run is visible only
   here and in the Actions tab — read that run's log directly and fix forward
   (upgrade the vulnerable dependency the scan names, or waive the advisory in
   this repository's `osv-scanner.toml` with a reason and an expiry, the
   [gate's reference doc](https://github.com/hivecommons/hive/blob/v6/src/docs/osv-lockfile-scan-gate.md)
   documents how). A `cancelled` conclusion has two causes, so check the run's jobs
   (`gh run view <run-id>`): if a job hit its `timeout-minutes`, the run still
   evaluated its alert job, the tracking issue above is open or commented, and the
   timed-out job is the one to fix; if the run itself was cancelled (by hand,
   `gh run cancel` or a concurrency group), the alert job was cancelled with it and
   no tracking issue was opened, so read the run's timeline for why and re-run the
   workflow. Either way, `schedule-freshness` stays red until a scheduled run goes
   green (a `gh run rerun` of a scheduled run keeps its `schedule` event; a manual
   dispatch does not), the same recovery any open tracking issue waits on. The last
   tracking issue in the list does not close itself: close it by hand.
   For `news.yml`, also follow
   [the News refresh runbook](news-refresh-failure.md).
5. Every outage or link-rot week the schedule missed went unchecked: run the probe and
   a full link check (`gh workflow run links.yml`) before closing the incident.

## A push run on main is red

When any job of a Link check run for a push to `main` fails or times out, the workflow
opens, or comments on, one issue titled `ci: push run on main failing`. GitHub Pages
deploys from `main` whether or not that run is green, so check the live site as well.

1. Open the run linked from the issue's newest comment (or its body) and find the failed
   job: `gh run view <run-id> --log-failed --repo hivecommons/hivecommons.github.io`.
2. For `schedule-freshness`, use the section above. For any other job, use the
   [per-job triage table](weekly-link-check-failure.md#triage): the same gates run weekly.
3. `viewport` can fail intermittently in headless WebKit (#578, #581, #600). If the log
   shows a browser fault and not a layout assertion, re-run the failed jobs:
   `gh run rerun <run-id> --failed --repo hivecommons/hivecommons.github.io`.
4. If the commit is at fault, fix forward or [roll back](release-rollback.md).

The issue closes itself on the first green push run. A re-run keeps its push event, so
re-running to green closes it too; a manual dispatch or a scheduled run does not.

A failed license scan on `main` opens its own issue, `fossa: license scan on main
failing`, which closes the same way. If its log says `FOSSA_API_KEY` is not set, restore
that repository secret (#501).

## After

- Re-run the `availability` job via manual dispatch and confirm it passes.
- The `availability: live-site probe failing` issue closes itself on the first green
  scheduled probe (the `availability-recovered` job comments the recovering run and
  closes it), so closing it by hand is no longer part of the incident. If you want the
  cause on record before the next scheduled probe closes the issue, comment it there;
  a manual dispatch passing does not close the issue — only a scheduled run does.
- If visitors were affected for more than one probe interval, record it with the
  [postmortem template](postmortem-template.md).

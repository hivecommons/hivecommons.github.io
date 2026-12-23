# Runbook: the live-site availability probe is failing

The **Link check** workflow (`.github/workflows/links.yml`) runs its `availability`
job on a 6-hour schedule and on manual dispatch. It requests the live homepage,
`/stories/`, the `/projects/` and `/integrations/` catalog pages, `/accessibility/`, `/docs/`,
the `/code/`, `/discord/` and `/join/` shortcut redirects,
`/llms.txt`, `/sitemap.xml`, `/robots.txt`, `/.well-known/security.txt`, `/404.html`,
the software-factory project site (/software-factory/) and the benchmarks project site
(/benchmarks/) over HTTPS and fails unless every one returns HTTP 200 — and, because a
parked domain or a placeholder page also answers 200, unless the served bytes are the
site's: the homepage must carry the `<title>` of the committed `index.html`, and every
probed page but the 404 page must not match the soft-404 pattern `scripts/check-links.sh`
applies to external links. The job also fetches the homepage's rendering assets — the
stylesheet the committed `index.html` links and the self-hosted fonts that stylesheet
references, both derived from the checkout — and fails unless each returns HTTP 200 with
a non-empty body that is not an error page, so a 404'd or replaced asset on the deployed
origin cannot pass every scheduled check while the site renders unstyled (#484). The job
also asks YouTube's oEmbed endpoint about every featured talk the committed pages embed
(the youtube-nocookie.com iframes in the homepage's Hive in practice section), because the
embed endpoint itself answers HTTP 200 with an error player for a video that was deleted or
made private — only oEmbed, 200 for an available video and 400 for a nonexistent one, can
see a removed talk (#510). The job also probes each shortcut redirect's destination — the
external URL the committed redirect page's meta-refresh sends visitors to (the docs site,
the GitHub org, the Discord invite, the Google Group, the meeting agenda and calendar),
derived from the checkout so a retargeted shortcut cannot rot the list — and fails unless
that destination answers one of the statuses the workflow's per-destination allowlist
(`DEST_STATUS_ALLOW` in the availability job) declares for it, so an expired Discord invite
or a moved Google document shows red within one 6-hour probe instead of waiting for the
full link-rot check (#487). Every request is also timed: the job records how long each page,
asset and talk answer took, fails any page or rendering asset that returns 200 slower than
a 10-second slow-origin threshold — a degraded origin that is slow but alive now shows red
in the run history instead of waiting to cross the 30-second timeout and become an outage —
and reports with a warning annotation when a 200 arrived only after curl retried past a
transient fault, so an intermittent fault leaves a trace even on a green run (#518). The job
also fetches the insecure origin `http://hivecommons.dev/` and fails unless it answers
with a 301/308 redirect to the https site — the answer Pages gives while the repository's
"Enforce HTTPS" setting is on; with it off, the insecure origin serves the site over
plain HTTP to any visitor arriving on the insecure scheme and nothing else would notice
(#502). The job also probes the non-apex `www` origin `https://www.hivecommons.dev/`,
which resolves to the Pages servers and must answer over valid TLS with the same
redirect to the apex: while the certificate for that hostname is not provisioned the
handshake presents the `*.github.io` certificate, so every `www` visitor gets a browser
security error before any HTTP response — a shape no apex-origin probe and no link
check (they normalize `www` URLs to the apex) can see (#496). The job
also checks the deployment itself is current
(issue #442): it fails when the newest `github-pages` deployment failed, is stuck,
or is stalled behind `main` — the failure shape where the site keeps serving the
last successful build with every content marker intact. The job also checks the
custom domain's TLS certificate (issue #497): GitHub renews the Pages certificate
for `hivecommons.dev` roughly monthly, and a renewal that stalls would pass every
check above until the certificate is invalid and visitors get browser errors — so
the job reads the served certificate's expiry and fails when fewer than 14 days of
validity remain, while the site is still up. That read covers the `www` origin too
(issue #566): GitHub provisions that hostname's certificate separately from the
apex's, and its renewal once stalled past expiry unwatched — the Pages edge then
served the `*.github.io` certificate there — so the `www` certificate is held to
the same 14-day threshold, and a certificate that does not cover the hostname is
reported as the unprovisioned shape rather than read as that hostname's remaining
lifetime. The same deploy check
covers the sibling Pages project repos that serve the two project sites (issue
#511): each sibling's newest `github-pages` deployment must have succeeded and be
current against that sibling's own `main`, so a stalled sibling build serving the
homepage hero's stale iframe content fails the job the same way. The job also
probes the front-door origins outside the apex — the origins the committed pages
and `llms.txt` send visitors to that this repository does not serve, each mapped
with a tier in [the web-origin map](web-origins.md): the hosted-Hive app behind
the primary "Request a Hive →" CTA, the docs site, spektacular.dev and dibs — and
fails unless each front-door row's probe URL answers HTTP 200 within 10 seconds
over valid TLS and its certificate keeps 14 days of validity, so an outage or a
lapsed certificate on the main conversion path shows red in one 6-hour probe
instead of a week (#508). Use this runbook
when that
job is red and no recent
deploy explains it; for a bad commit, use the [rollback runbook](release-rollback.md).

## Who is affected

Every visitor to `https://hivecommons.dev/`, plus anyone following a shortcut redirect
or an LLM crawler reading `llms.txt`. A failure of the `www` origin probe alone affects
visitors arriving on `https://www.hivecommons.dev/` — they get a browser security error
before any page loads. A failure that persists across two consecutive
probe runs (about 12 hours) should be treated as an outage, not a blip.

## Triage

A failed scheduled probe opens (or comments on) one open issue titled
`availability: live-site probe failing`, via the workflow's `availability-alert` job,
which runs only on scheduled runs. Start there: its body and comments link each
failed run, so the number of comments shows how many probe intervals have failed.
Manual re-runs do not add to it.

The alert issue closes itself: on the first green scheduled probe after a failure,
the workflow's `availability-recovered` job comments the recovering run on the open
issue and closes it, so an open issue means the outage is still in progress (or was
when the last probe ran). A human re-opening the issue after such an automatic close
means the probe is flapping — treat the interleaved green and red runs as one
incident, not two.

1. Read the failing step's log: each `::error::` line names a URL and its HTTP status
   (or, for a 200 with wrong content, the body check that failed), and the final
   `N of M probed pages, rendering assets, featured talks, shortcut destinations and the
   origin redirects (insecure and www)` line tells one path (or asset, or talk, or destination)
   from every path directly.
   A connection or TLS error (`HTTP 000`) points at DNS, certificate or network; a
   `404` on one path points at content; a `404` or other error on every path points
   at Pages or the custom domain.
   A slow-origin error means the URL answered 200 but slower than the 10-second
   threshold; a `::warning::` annotation means the URL answered 200 only after curl
   retried past a transient fault — treat warnings that recur on the same URL across
   runs as degradation, not noise (#518).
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
| Certificate check fails: the apex certificate has fewer than 14 days of validity left (or is already expired) | GitHub's automatic renewal of the Pages certificate for the custom domain has stalled or failed (#497) | Review Settings → Pages for DNS or HTTPS warnings; confirm the custom domain's DNS records still point at Pages; re-save the custom domain to re-trigger certificate provisioning — the site stays up until the certificate actually expires, so act before it does |
| Certificate check fails: the www origin's certificate is below the 14-day threshold, expired, or the check reports the `www` hostname is served a certificate that does not cover it | GitHub's renewal of the separately provisioned `www` certificate has stalled (#566), or that certificate was never (re-)provisioned (#496) — the apex's certificate renews independently and can stay healthy while the `www` one lapses, and once it lapses the edge serves `*.github.io` there | Re-save the custom domain in Settings → Pages to re-trigger certificate provisioning (see the custom-domain row above); the www probe fails the same run while the certificate is missing, and both go green together once it is provisioned |
| One or two paths return 404 | Redirect page or top-level page removed or renamed | Fix the `MAP` in `make-redirects.sh` and re-run `./make-redirects.sh`; do not hand-edit generated redirect pages |
| Only the software-factory project site (/software-factory/) fails | That path is served by the sibling `hivecommons/software-factory` Pages repo, not this one | Triage in that repo's Pages settings and latest build; nothing here can fix it |
| Only the benchmarks project site (/benchmarks/) fails | That path is served by the sibling `hivecommons/benchmarks` Pages repo, not this one | Triage in that repo's Pages settings and latest build; nothing here can fix it |
| A path returns 5xx or times out intermittently | Pages/CDN degradation | Re-run after a few minutes; escalate only if it persists |
| Pages answer 200 but the run fails the slow-origin threshold: one or more URLs answered in more than 10 seconds | Pages/CDN degradation — the origin is alive but slow, invisible to a status-only probe until it crosses the 30-second timeout (#518) | Read each URL's recorded duration in the run's log and compare with earlier runs; check <https://www.githubstatus.com/> for a Pages incident; escalate only if it persists across consecutive runs |
| Deploy check fails: the newest `github-pages` deployment is failed or errored, stuck pending, or stalled behind `main` past the 48-hour window | A Pages build failed after a merge (the site keeps serving the last successful build), or the deployment pipeline stopped picking up pushes to `main` (#442) | Read the deployment and its build: `gh api repos/hivecommons/hivecommons.github.io/pages/builds/latest` (its `status` and `commit`); re-run the failed build from the repository's Pages settings or by pushing; for a commit whose build is genuinely broken, fix forward or use the [rollback runbook](release-rollback.md) |
| Sibling deploy check fails: a project site's newest `github-pages` deployment is failed or errored, stuck pending, or stalled behind that sibling repo's `main` past the 48-hour window while its path keeps answering 200 | The sibling Pages repo's build failed after a merge there, or its deployment pipeline stopped picking up its pushes (#511): the path keeps serving that repo's last successful build, so the homepage hero's iframe shows stale content while every probe stays green | Read the sibling's deployment named in the error (its `::error::` line starts with the `owner/repo`) and its build: `gh api repos/hivecommons/software-factory/pages/builds/latest` (or the `hivecommons/benchmarks` equivalent); re-run the failed build from that repo's Pages settings or by pushing there; nothing in this repository can fix it |
| 200 with wrong content: the homepage fails its `<title>` check or a page fails the soft-404 check | The custom domain lapsed and is parked, or a serving-layer misconfiguration publishes placeholder or error HTML with a 200 status | `curl -s https://hivecommons.dev/` and compare the body with the committed `index.html`; confirm `CNAME` and the Pages custom-domain state; if a deploy published wrong content, use the [rollback runbook](release-rollback.md) |
| A rendering asset fails: the stylesheet or a self-hosted font returns 404, an empty body, or (stylesheet) a soft-404 body while every probed page stays 200 | The deployed build dropped or replaced a rendering asset (#484) — a Pages build or serving difference between the committed tree and the live origin, which the page probes' HTML markers cannot see | `curl -sI https://hivecommons.dev/style.css` and the fonts under `assets/fonts/`; compare the served bytes with the committed file; check the newest `github-pages` deployment (the deploy-check row above) and re-deploy, or use the [rollback runbook](release-rollback.md) |
| A featured talk is unavailable: the oEmbed probe returns a non-200 for a YouTube video id while every page and rendering-asset probe stays 200 | The talk's video was deleted or made private on YouTube — the embed endpoint still answers HTTP 200 with an error player, so only oEmbed sees it (#510) | Not a Pages problem: the page serves fine and a redeploy fixes nothing. The video's owner (the talk's speaker or the channel that published it) must restore the video or provide a replacement; if the talk is gone for good, replace the embed in `index.html` and update `scripts/featured-video.test.mjs` |
| A shortcut destination fails: the probe names an external URL (a shortcut redirect's meta-refresh target) that answered a status its `DEST_STATUS_ALLOW` entry does not declare — an expired Discord invite answering 404, a moved Google document, a renamed YouTube or Twitch channel — while every probed page on this site stays 200 | The external service the shortcut points at is gone, moved or answering differently — not this repo's Pages deploy (#487) | Not a Pages problem: the redirect page itself serves fine. curl the named URL: if the service moved or the invite expired, update the `MAP` in `make-redirects.sh` and re-run `./make-redirects.sh`; if the service legitimately answers a new status to a plain curl, widen its `DEST_STATUS_ALLOW` entry in the availability job with the reason |
| The insecure origin `http://hivecommons.dev/` fails: it answers 200 over plain HTTP instead of a 301/308, or redirects to another http URL | The repository's Pages "Enforce HTTPS" setting is off (#502) — a repo-admin toggle GitHub can also leave unset when the custom-domain certificate has problems (the `www` origin has already shown that shape, #496/#497) | A repository admin turns it on in Settings → Pages (Enforce HTTPS); if GitHub refuses because the certificate is not provisioned, re-save the custom domain to re-trigger provisioning (see the custom-domain row above) and re-enable enforcement after it |
| Only the www origin fails: `https://www.hivecommons.dev/` returns HTTP 000 (a failed TLS handshake) or no longer redirects to the apex, while every apex path stays 200 | The `www` record resolves to the Pages servers but the certificate for that hostname is not provisioned — the handshake presents the `*.github.io` certificate, a browser security error before any HTTP response — or the custom-domain redirect is gone (#496) | Confirm the `www` record still CNAMEs to `hivecommons.github.io` and `CNAME` still pins the apex; review Settings → Pages for the custom domain and its HTTPS state, and re-save the custom domain to re-trigger certificate provisioning (see the custom-domain row above); if the `www` record is instead meant to be removed, remove it at the DNS provider and drop the www probe from the `availability` job and the `www` origin from `scripts/cert-expiry.mjs`'s default read in the same change |
| A front-door origin fails: `scripts/web-origins.mjs` reports a probe URL on an origin outside the apex (the hosted-Hive app, the docs site, spektacular.dev, dibs) answering non-200, slower than 10 seconds, or with a certificate expiring in under 14 days, while every apex probe stays green | That origin is served by another repository or service, not this one (#508) | Look up the origin's row in [the web-origin map](web-origins.md) for the repository or service that serves it and triage there (its hosting, DNS and certificate); nothing in this repository can fix it. If the origin was moved or retired, update its row, the homepage JSON-LD and `llms.txt` in the same change |
| The probe URL list no longer matches the site | A probed page was intentionally removed | Update the list in the `availability` job and keep `scripts/availability-probes.test.mjs` passing; never drop a probe just to turn the job green |

## The `schedule-freshness` job is red

A red probe needs a probe that ran. When the schedule itself has stopped, nothing
above fires: no red run, no issue. The Link check workflow's `schedule-freshness` job
covers that case. On pushes to `main` it runs `node scripts/schedule-freshness.mjs`,
which fails when a workflow with a `schedule:` trigger (`links.yml`, `scorecard.yml`)
is not `active`, when its latest scheduled run is older than twice its shortest cron
cadence, or when that run concluded in failure — a workflow that fires on cadence but
fails every week stays active and fresh, so the red run itself is a freshness problem
too. Each `::error::` line names the workflow and either its state or the time, URL
and conclusion of its last scheduled run.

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
4. Active, fresh, but concluded in failure: the schedule fires and the run is red. Open
   the tracking issue the workflow's alert job holds open (`availability: live-site
   probe failing`, `link check: weekly scheduled run failing` or `scorecard: weekly
   scheduled run failing`), read that failed run's log, and fix forward. The job stays
   red until a scheduled run goes green, the same recovery the tracking issue waits on.
5. Every outage or link-rot week the schedule missed went unchecked: run the probe and
   a full link check (`gh workflow run links.yml`) before closing the incident.

## After

- Re-run the `availability` job via manual dispatch and confirm it passes.
- The `availability: live-site probe failing` issue closes itself on the first green
  scheduled probe (the `availability-recovered` job comments the recovering run and
  closes it), so closing it by hand is no longer part of the incident. If you want the
  cause on record before the next scheduled probe closes the issue, comment it there;
  a manual dispatch passing does not close the issue — only a scheduled run does.
- If visitors were affected for more than one probe interval, record it with the
  [postmortem template](postmortem-template.md).

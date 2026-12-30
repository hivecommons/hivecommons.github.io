# Web origins

This is the map of the web origins hivecommons.dev sends visitors to, the rule for where
a new project's surface lives, and the minimum monitoring each origin gets (#508). Before
#508 the origins grew one case at a time, and nothing in this repository watched the
origin behind the homepage's primary "Request a Hive →" call to action.

## The map

`scripts/web-origins.mjs` reads this table and `scripts/web-origins.test.mjs` checks it.
Every `https://` origin on a registered domain (`hivecommons.dev` or `spektacular.dev`)
that a committed page or `llms.txt` links to must have a row here. Each row needs a
probe URL that answers HTTP 200 and a tier, so an origin cannot go live on the front
door without monitoring. A `front-door` row's **Served from** cell must also name the
owning repository as a backticked `owner/repo` (#692): this repository does not serve
those origins and cannot fix them, and the probe's error lines carry that owner
(`served by owner/repo`) so the relay step in the availability runbook has a
machine-derived target instead of a prose sentence nothing enforces. A row may also
name **Deep probes**: specific pages on that
origin, beyond the probe URL, that a front-door page links to directly and that must
not be allowed to degrade silently (#674 — the stories page links the contributor-relay
docs page five times, across three distinct anchor targets, and it answered 200 in
~14 s with every scheduled check green because nothing probed it; see the tier rules
below).

| Origin | Probe URL | Served from | Named by | Expected marker | Deep probes | Tier |
|--------|-----------|-------------|----------|-----------------|--------------|------|
| `https://hivecommons.dev` | `https://hivecommons.dev/` | this repository (GitHub Pages) | every page | - | - | apex |
| `https://hive.hivecommons.dev` | `https://hive.hivecommons.dev/get-started` | the hosted Hive service (`hivecommons/hive`) | the homepage's "Request a Hive →" CTA, the Hive JSON-LD `url`, `llms.txt` | `<title>Get started — put your project on autopilot</title>` | - | front-door |
| `https://docs.hivecommons.dev` | `https://docs.hivecommons.dev/` | `hivecommons/docs` | the nav's Docs link, the `/docs` and `/doc` shortcuts, the "Self-host instead" CTA, `llms.txt` | `<h1>What is Hive Commons?</h1>` | `https://docs.hivecommons.dev/docs/hive/contributor-relay` -> `<h1>ClankeR contributor relay</h1>` | front-door |
| `https://spektacular.dev` | `https://spektacular.dev/` | `hivecommons/spektacular-website` | the Spektacular hero slide's "Get started" button, its JSON-LD `url`, `llms.txt` | `<title>Spektacular - Spec-driven development with AI</title>` | - | front-door |
| `https://dibs.hivecommons.dev` | `https://dibs.hivecommons.dev/` | `hivecommons/dibs` | the dibs entry in `llms.txt` | `<title>DIBS — the open-source idea exchange</title>` | - | front-door |

The two paths on the apex that sibling repositories serve, /software-factory/ and
/benchmarks/, are paths and not origins. The `PROJECT_SITES` list in
`scripts/check-links.sh` tracks them, and the apex availability probe and the sibling
deploy-freshness check already watch them (see
[the README's availability section](../README.md#availability-monitoring)).

## Tiers

- **apex**: the existing `availability` job checks these. That covers the page loop, the
  body and asset checks, the insecure-origin redirect probe, `scripts/cert-expiry.mjs`
  and the deploy-freshness checks.
- **front-door**: the minimum for any origin that a front-door CTA or `llms.txt` names.
  On the same scheduled runs, the `availability` job runs `node scripts/web-origins.mjs`,
  which checks three things for each front-door row:
  1. The probe URL must answer HTTP 200 within 10 seconds over valid TLS.
  2. The origin's certificate must cover the origin's hostname and have at least 14
     days of validity left. This is the same read `scripts/cert-expiry.mjs` applies to
     the apex: a hostname whose Pages certificate has lapsed is served the
     `*.github.io` fallback instead (#566), which the check names as the
     unprovisioned shape rather than misreading its expiry as the origin's (#672).
  3. The served body must contain the **Expected marker** (#623, #647). A parked
     domain or placeholder page that answers 200 without the marker fails.

  Every **Deep probe** the row names gets the same rule 1 and rule 3 applied to its own
  URL, with its own marker: the page must answer HTTP 200 within 10 seconds and serve
  the marker. A deep probe exists because the probe URL alone watches only one page of
  an origin — the docs origin's root redirects and answers in under a second, while a
  page the front door links to directly answered 200 in ~14 s with every scheduled
  check green (#674). The 10-second threshold is the front-door tier's own bound, not
  the weekly link checker's 45-second budget (`EXTERNAL_TIMEOUT` in
  `scripts/check-links.sh`), so a deep page degrading past it alerts here instead of
  waiting to re-redden the weekly check at the next cliff. A deep probe that is slow
  today fails today: that failure is the alert, and it clears when the owning
  repository fixes the page.

  Copy a literal `<title>` or short sentinel from the owning repository's published
  page into backticks. Check it against the raw HTML at the probe URL after redirects.
  The docs root redirects to the community introduction, so its marker is the page's
  heading. The title contains a pipe, which the map parser treats as a column separator.
  If a redesign changes the marker, verify the new page against its source before
  updating the pin. A dash in the Expected marker column skips the body check and is
  reserved for the apex row; a dash in the Deep probes column means the row names
  none. A deep probe entry is a backticked URL, then `->` and its backticked marker,
  and the same pipe limitation applies to it. The run-time gate applies deep probes
  only to front-door rows, and there the marker is required (#647,
  `scripts/web-origins.test.mjs` enforces it); a deep probe named on any other row
  would pass every gate unprobed, so keep them on front-door rows.

  A failure goes into the `availability: live-site probe failing` tracking issue, like
  any other probe failure, and its `::error::` lines name the owning repository the
  row's **Served from** cell declares. The [availability runbook](availability-failure.md)
  has the triage row, which requires the triager to open an issue in that repository
  and link it in a comment on the tracking issue before triage is complete (#692): the
  tracking issue closes itself on the first green probe, so the linked upstream issue
  is the only durable record that the owner was told — before #692 the docs origin's
  deep probe was red for 9+ hours with no issue in `hivecommons/docs`, because the
  relay was a manual step nothing verified.

## Where a new project's surface lives

The default for a new project's website is a path on the apex served by the project's
own GitHub Pages repository, as /benchmarks/ is served by `hivecommons/benchmarks`. To
add one, add the path to `PROJECT_SITES` in `scripts/check-links.sh` with a
`# owner/repo` comment, and add it to the `availability` job's probe list. The path then
gets every apex check without any new monitoring.

A project that needs its own origin (a subdomain or a separately registered domain) adds
a row to the table above in the same change that first links to it, with tier
`front-door`. A newly registered domain also goes into `REGISTERED_DOMAINS` in
`scripts/web-origins.mjs` so that links to it are held to the map. The gate fails a link
to an origin that has no row.

Moving or retiring an origin means updating this table, the homepage JSON-LD and
`llms.txt` in the same change. Those surfaces hard-code the origins, so a move that
skips them breaks the machine-readable copies too.

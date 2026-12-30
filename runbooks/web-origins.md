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
door without monitoring.

| Origin | Probe URL | Served from | Named by | Expected marker | Tier |
|--------|-----------|-------------|----------|-----------------|------|
| `https://hivecommons.dev` | `https://hivecommons.dev/` | this repository (GitHub Pages) | every page | - | apex |
| `https://hive.hivecommons.dev` | `https://hive.hivecommons.dev/get-started` | the hosted Hive service (`hivecommons/hive`) | the homepage's "Request a Hive →" CTA, the Hive JSON-LD `url`, `llms.txt` | `<title>Get started — put your project on autopilot</title>` | front-door |
| `https://docs.hivecommons.dev` | `https://docs.hivecommons.dev/` | `hivecommons/docs` | the nav's Docs link, the `/docs` and `/doc` shortcuts, the "Self-host instead" CTA, `llms.txt` | `<h1>What is Hive Commons?</h1>` | front-door |
| `https://spektacular.dev` | `https://spektacular.dev/` | `hivecommons/spektacular-website` | the Spektacular hero slide's "Get started" button, its JSON-LD `url`, `llms.txt` | `<title>Spektacular - Spec-driven development with AI</title>` | front-door |
| `https://dibs.hivecommons.dev` | `https://dibs.hivecommons.dev/` | `hivecommons/dibs` | the dibs entry in `llms.txt` | `<title>DIBS — the open-source idea exchange</title>` | front-door |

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

  Copy a literal `<title>` or short sentinel from the owning repository's published
  page into backticks. Check it against the raw HTML at the probe URL after redirects.
  The docs root redirects to the community introduction, so its marker is the page's
  heading. The title contains a pipe, which the map parser treats as a column separator.
  If a redesign changes the marker, verify the new page against its source before
  updating the pin. A dash skips the body check and is reserved for the apex row.

  A failure goes into the `availability: live-site probe failing` tracking issue, like
  any other probe failure. The [availability runbook](availability-failure.md) has the
  triage row.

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

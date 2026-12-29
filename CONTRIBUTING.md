# Contributing to hivecommons.dev

This repository is the source for [hivecommons.dev](https://hivecommons.dev), a static
GitHub Pages site with no build step. Open pull requests against **`main`**, the default
branch. The `v4`/`v5` branch rules in the org-wide
[Hive Commons contributing guide](https://github.com/hivecommons/.github/blob/main/CONTRIBUTING.md)
were written for `hivecommons/hive` and do not apply here.

## Before you open a pull request

Run the checks from the repository root. The README's
[Local preview and running the checks](README.md#local-preview-and-running-the-checks)
section lists them, and they need only Python 3, Node.js 26, the version CI pins
(no `npm install`), and [ShellCheck](https://www.shellcheck.net/) for the shell lint:

```sh
node --test scripts/*.test.mjs
shellcheck make-redirects.sh scripts/*.sh
scripts/check-links.test.sh
scripts/check-redirects.test.sh
scripts/check-redirects.sh
scripts/check-build-output.test.sh
scripts/coverage-floor-sh.test.sh
```

CI additionally renders the pages in headless real browsers — Chromium, WebKit and Firefox,
in both color schemes (dark and light), plus one render per engine with default motion
(auto-advance and smooth scrolling enabled, #491)
(the `viewport` job running `scripts/viewport-layout.mjs`, which catches viewport layout
regressions the static gates cannot see, drives the Share-your-story dialog's open →
validate → prefilled-issue flow in a real browser, and presses real keys — a Tab walk
asserting visible focus indication, the dialog's focus trap and Escape contract, the
ACMM tablist's keyboard operability, #506, and both carousels' controls being
Tab-reachable and Enter/Space-activatable, #621). It also asserts the front
door's first-load weight budget (#633): the bytes the homepage's render
transfers must fit the budget `scripts/viewport-layout_weight.mjs` pins,
minus the allowance reserved for the sibling-served software-factory iframe —
whose live size the 6-hourly availability probe bounds instead, since no
pull request in this repository reviews that sibling repo's deploys. It is the
one gate with a local dependency, so run it locally only when changing page layout: `npm ci && npx playwright
install chromium webkit firefox`, then `node scripts/viewport-layout.mjs` (the Playwright version is
pinned in `package.json` / `package-lock.json` and rotated by Dependabot).

CI also runs the real Jekyll build GitHub Pages performs at deploy time (its `build`
job installs the `github-pages` gem set, version-pinned to the release GitHub's Pages
builder reports and watched for drift by the weekly `gem-drift` job (#520), and runs
`jekyll build` with the repository's
`_config.yml`, then asserts every published artifact came out of the build present,
non-empty and byte-identical to the committed file), so a
change that errors the build — or one the build silently complies with by dropping
or transforming a file — fails the check instead of the deployment. That validation
is CI-only: there is still no local build step.

The [pull request template](.github/pull_request_template.md) checklist covers this
repository's own rules:

- Shortcut redirects (`/discord`, `/meet`, …) are generated. Change the `MAP` in
  `make-redirects.sh`, then run `./make-redirects.sh`. Do not hand-edit the redirect pages.
- After you edit an inline `<script>`, run `node scripts/update-csp-hashes.mjs`.
- A new top-level page goes in `sitemap.xml`.
- A change to the integration lists in `integrations/index.html`, the project family in
  `projects/index.html`, or the sponsor, community-link or adopter lists in `index.html`
  must be mirrored in `llms.txt`.
- `llms.txt` has a completeness contract (`REQUIRED_FACTS` and `SURFACE_ANCHORS` in
  `scripts/llms-txt.test.mjs`): it must always carry the CNCF Sandbox status, ACMM, the
  hosted offering, and a pointer to every canonical surface the home page links. Removing
  one of these facts, or moving a surface's page, fails CI until the summary follows.
- The `/news/` releases list is generated: refresh it with `node scripts/update-news.mjs`,
  never by hand (the weekly News refresh workflow does it on a schedule and opens the
  pull request; `scripts/news-releases.test.mjs` fails when the committed list goes
  stale). The same run writes the list's Atom feed, `news/feed.xml` — also generated,
  never by hand.

Sign off every commit (`git commit -s`) for the Developer Certificate of Origin check.

### Required status checks

Opening the pull request is not the last gate: branch protection on `main`
must require a green run of every CI job that runs on a pull request —
exactly these:

- `build`
- `links`
- `redirects`
- `test`
- `viewport`

A change that errors the real Jekyll build (`build`) or breaks the rendered
layout in any engine, width or color scheme (`viewport`) must not be able to
merge green (#428, #431). When you add a job to `.github/workflows/links.yml`
that runs on every pull request, add it to the `main` branch protection rule's
required status checks as well (repository Settings → Branches → the rule for
`main`): `scripts/ci-wiring.test.mjs` fails the build until the list above
names every such job, so the workflow, this list and the rule cannot drift
apart silently.

## When to add a new check

The checks suite is complete unless a failure has actually been observed. A new gate
must cite the regression or failure class that motivates it: an issue, a broken
deployment or a merged change that shipped the defect. The strongest gates in the suite
follow this pattern: the viewport gate's hero-clip and carousel assertions (#364, #408),
the real-Jekyll `build` job and the deploy-freshness check (#428), and the byte-identical
build compare (#475). Finding a state, branch or document that no gate covers yet is not
enough on its own. Uncovered-state enumeration and coverage-of-coverage gates do not meet
the bar.

This site is a few hand-written pages. Every gate is permanent maintenance surface:
pinned toolchains, the three-engine browser matrix, and hand-maintained baselines that
every later edit must keep step with. Extending an existing gate to catch an observed
failure is preferred to adding a new one. When no failure is in hand, spend the
capacity on the site's content: its accuracy, its stories and its listings
([open issues](#finding-something-to-work-on)).

## Finding something to work on

- [`good first issue`](https://github.com/hivecommons/hivecommons.github.io/labels/good%20first%20issue)
  and [`help wanted`](https://github.com/hivecommons/hivecommons.github.io/labels/help%20wanted)
  issues are ready to pick up. Comment on the issue before you start.
- Found a broken link, a dead redirect or wrong content? Use the
  [Website problem form](https://github.com/hivecommons/hivecommons.github.io/issues/new?template=site_problem.yml).
  Problems with Hive itself go to the
  [hive issue tracker](https://github.com/hivecommons/hive/issues/new/choose).

## Questions

Ask on [Discord](https://hivecommons.dev/discord) or bring it to the biweekly
[Hive Commons community meeting](https://docs.hivecommons.dev/docs/community/meetings).

For review, governance and the AI-agent contribution policy, see the org-wide
[contributing guide](https://github.com/hivecommons/.github/blob/main/CONTRIBUTING.md).

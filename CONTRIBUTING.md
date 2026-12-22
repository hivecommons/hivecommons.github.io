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
regressions the static gates cannot see, and drives the Share-your-story dialog's open →
validate → prefilled-issue flow in a real browser). It is the one gate with a local
dependency, so run it locally only when changing page layout: `npm ci && npx playwright
install chromium webkit firefox`, then `node scripts/viewport-layout.mjs` (the Playwright version is
pinned in `package.json` / `package-lock.json` and rotated by Dependabot).

CI also runs the real Jekyll build GitHub Pages performs at deploy time (its `build`
job installs the `github-pages` gem set and runs `jekyll build` with the repository's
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
- A change to the integration, sponsor, community-link or adopter lists in `index.html`
  must be mirrored in `llms.txt`.

Sign off every commit (`git commit -s`) for the Developer Certificate of Origin check.

## When to add a new check

The checks suite is complete unless a regression or a failure class has actually
been observed on this site. That is the bar for a new gate: it must be motivated
by an observed failure — the pattern behind the suite's strongest gates (#364, a
hero title clipped on 320px viewports; #408, carousel slides unreachable on
desktop and tablet; #428, the Pages build silently diverging from the committed
tree; #475, built bytes differing from the committed bytes) — not by the
observation that some state is not yet covered by a gate. Uncovered-state
enumeration always finds more; every gate it spawns is permanent maintenance
surface (pinned toolchains, ratcheted baselines, CI minutes) on a three-page
site.

So bring the failure first — an issue, a screenshot, a broken deployment — and
the gate that prevents it. Without an observed failure, the work this repository
needs is content accuracy: the pages, their links and their listings, found
through [Finding something to work on](#finding-something-to-work-on).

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

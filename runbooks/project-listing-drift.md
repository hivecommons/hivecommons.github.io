# Project listing drift

The `listing-drift` job in the **Link check** workflow
(`.github/workflows/links.yml`) runs `node scripts/project-drift.mjs` on the weekly
scheduled run and on manual dispatch. It lists the hivecommons org's public repositories,
keeps those that ship (a release, or a docs presence via a homepage or GitHub Pages),
subtracts the repositories the site already lists and the deliberately unlisted names in
`scripts/project-drift-allowlist.txt`, and reports the remainder. On scheduled runs it
opens, comments on or closes one tracking issue titled
`project listing drift: shipping repositories unlisted on hivecommons.dev`; a manual
dispatch only reports. See [the README's project listing drift
section](../README.md#project-listing-drift) for the background.

## The tracking issue is open

A repository named there ships but appears nowhere in the project cards or
`llms.txt`. Decide which of the two it is:

1. **It is a project people should discover.** List it: add a card to the `#projects`
   carousel in `projects/index.html` and a bullet to the `## Projects` section of `llms.txt`, in
   the same order (`scripts/llms-txt.test.mjs` fails otherwise), and keep the JSON-LD
   `SoftwareApplication` nodes in step (`scripts/jsonld-contract.test.mjs`). In the same
   change, add the name to `PROJECT_NAMES` in `scripts/carousels.test.mjs` (that file fails
   otherwise), to the `story-projects` datalist in `stories/index.html`, the story form's
   project choices (`scripts/page-markup.test.mjs` fails otherwise), to the
   "The family also includes ..." sentence in `index.html`, which no test checks, and to
   `CANDIDATE_REPOS` in `scripts/story-solicitation.mjs` so the story-solicitation board
   scans it (`scripts/story-solicitation.test.mjs` fails otherwise; a repository deliberately
   outside the board's pool goes to `scripts/story-pool-allowlist.txt` instead). Merging that
   change clears the drift; the next weekly run comments the recovery on the tracking
   issue and closes it.
2. **It is deliberately unlisted** (a tap, a redirect utility, an internal tool). Add its
   repository name to `scripts/project-drift-allowlist.txt` with a short comment saying
   why. The next weekly run no longer reports it and closes the tracking issue once
   nothing else is unlisted.

Do not silence the issue by editing the script's shipping filter: a repository with a
release or a docs presence is a shipping project by definition, and widening the filter
hides the next genuinely missing project too.

## The job is red

On a scheduled run the workflow's `monthly-and-drift-alert` job also opens, or comments
on, the issue `scheduled jobs: listing drift or story solicitation failing`. It does
not close itself: close it by hand once a later run of the job it reported is green.

The job fails only when it could not determine the answer: the GitHub API request for the
org's repositories (or a release probe) failed, or `projects/index.html` / `llms.txt` no longer
parse — an empty or missing `#projects` carousel or `## Projects` heading leaves the listing empty,
and every shipping repository would be reported, which the script treats as a broken
surface rather than a verdict. Read the failing step's log, fix the cause and re-run the
job from the Actions tab. Drift itself never fails the job; it opens the tracking issue
instead.

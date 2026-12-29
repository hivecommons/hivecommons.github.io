# Runbook: feeding the contributor stories page

The [contributor stories page](https://hivecommons.dev/stories/) publishes only
stories with public GitHub evidence, and its intake is pull-based: stories
arrive as issues labelled `contributor-story` in
[hivecommons/hive](https://github.com/hivecommons/hive), so nothing reaches the
page unless somebody submits — and nobody submits unless somebody asks. Issue
[#493](https://github.com/hivecommons/hivecommons.github.io/issues/493) decided
how the asking happens: a **standing solicitation**, recorded here. Once a
month, the `story-solicitation` job of the **Link check** workflow
(`.github/workflows/links.yml`) runs `scripts/story-solicitation.mjs`, which
opens or refreshes one tracking issue — `stories: contributor-story
solicitation board` — listing exactly who to invite this month. The job runs
only on the monthly schedule and on manual dispatch; pull-request and push runs
never touch issues.

This runbook is for the maintainers doing that asking, and for anyone wondering
why the board looks the way it does.

## What the board computes

- **Contributor candidates**: the human authors of pull requests merged in the
  last 45 days across the board's pool of seventeen org repositories, each
  listed with one merged pull request as the public evidence link. The board
  scans two pools (#574):
  - the **numbers pool** — the eight org repos the stories page's own "By the
    numbers" figures count: `hivecommons/hive`, `docs`, `pluk`, `hotshot`,
    `promptargs`, `rationguard`, `dibs` and `crux`;
  - the **newer-repo superset** — `quorum`, `quorum-companion`, `buzzsaw`,
    `forager`, `spektacular`, `homebrew-hive`, `benchmarks`, `colony` and this
    site itself (`hivecommons/hivecommons.github.io`), where merged human work
    the numbers pool never sees also earns an invitation.

  The board's pool is a superset of the numbers pool, never a different set:
  the published figures and their queries are unchanged, and no public number
  moves when the board's pool widens. Excluded: bot accounts (the hive's App,
  dependabot, github-actions), GitHub handles that already have a story card on
  the page, and the logins listed in this repository's `OWNERS` — the
  maintainers run the solicitation, and a maintainer's progression is what the
  maintainer-grant cards already tell. The 45-day window on a monthly cadence
  deliberately overlaps, so a contributor who merges near a month boundary is
  on two boards, not zero.
- **Adopter candidates**: the production adopters named in
  [`llms.txt`](../llms.txt). None of them has an adopter story on the page
  yet, and an adopter story — production use, not contributor progression — is
  a kind of evidence the page does not have at all today. If the board instead
  says it could not parse the adopters sentence, the wording in `llms.txt`
  changed: check it by hand and teach `scripts/story-solicitation.mjs` the new
  wording.
- **A truncation note** when a repository's scan hits its page cap (150 pages
  of pull requests); the candidate list that month may be incomplete.

The board issue is regenerated, not appended: each monthly run replaces its
body wholesale, so the board always describes the current window. Its
checklist also carries the standing housekeeping reminder to refresh the
"By the numbers" section of [`stories/index.html`](../stories/index.html) when
its "as of" date is more than a month old.

## Sending an invitation

One message per person, no chasing. Any channel that reaches them:

- a comment (or a gentle mention) on the merged pull request the board links,
- a Discord message, or
- email via the mailing list contact.

Point at the intake, not at a person: the story form at
<https://github.com/hivecommons/hive/issues/new?template=contributor-story.yml>,
or the Share-your-story dialog on the stories page, which prefills the same
form. A workable shape:

```text
Hi @handle — your pull request #N was merged to <repo> recently. The Hive
Commons site keeps a contributor stories page, and we'd love to add yours:
what you set out to do, what the relay or the agents did, and what changed
for you afterward. If you're willing, the form takes a few minutes:
https://github.com/hivecommons/hive/issues/new?template=contributor-story.yml
No pressure and no deadline — and feel free to ignore this.
```

For an adopter, the same shape with different questions: what they run Hive on,
what it replaced or added, what they would tell another operator. An adopter
story needs public evidence too — a blog post, a talk, a repo, or a public
statement they can link.

## When a story arrives

Nothing on the site changes automatically. The flow the page already promises:

1. The contributor opens the `contributor-story` issue in hivecommons/hive
   (the dialog prefills it; the form applies the label).
2. A maintainer reviews it against the page's evidence bar: public links to the
   PRs, issues or maintainer records that show the progression — the same bar
   `scripts/story-cards.test.mjs` enforces mechanically once the card exists.
3. The card is hand-copied into `stories/index.html` in its own PR, following
   the existing cards' markup (avatar, handle link, one `<h3>`, an
   `inline-link` to the evidence). The story-cards and page gates check it.

If a candidate declines or does not respond, tick them off the board with a
word — the point of the checklist is that the asking is visible, not that
everyone says yes.

## The job is red

On a scheduled run the workflow's `monthly-and-drift-alert` job also opens, or comments
on, the issue `scheduled jobs: listing drift or story solicitation failing`. It does
not close itself: close it by hand once a later run of the job it reported is green.

A red `story-solicitation` job delays nothing user-facing: the board issue is
internal data, and the page is untouched. Read the failing step's log:

- **`gh api` failed** (rate limit, 5xx): the script makes roughly 70 read-only
  API calls per run, far under the authenticated limits; a persistent failure
  is an outage or a token problem, not volume. Re-run the job manually once
  the cause clears:
  `gh workflow run links.yml --repo hivecommons/hivecommons.github.io`
  (the job also accepts manual dispatch from the Actions tab).
- **The board issue could not be opened or edited**: check the job's
  `issues: write` permission is still present — `scripts/story-solicitation.mjs`'s
  `wiringProblems` (run by `scripts/story-solicitation.test.mjs`) fails the PR
  that drops it, so a red job here means something out-of-band changed.

The board issue itself never closes; each monthly run rewrites it. If it was
closed by hand, the next run opens a fresh one with the same title.

## Changing the pool

The two pools, the lookback window and the page cap are constants at the top
of `scripts/story-solicitation.mjs` (`NUMBERS_REPOS`, `CANDIDATE_REPOS`,
`LOOKBACK_DAYS`, `MAX_PAGES`), each with its rationale. `NUMBERS_REPOS` is the
eight repositories behind the stories page's "By the numbers" figures: a
change to it must update the queries documented in that section of
`stories/index.html` in the same PR, so the page and the pool keep speaking
about the same set. `CANDIDATE_REPOS` is the board's candidate pool and
extends `NUMBERS_REPOS` with the newer org repos (#574): a repository joins
the board alone by adding it there — the published figures do not move. That
step is not optional anymore: a repository the site lists as a project must
join `CANDIDATE_REPOS` in the same PR as its listing, because the pool parity
check in `scripts/story-solicitation.test.mjs` (`unscannedRepos` in the
script) fails otherwise — colony drifted exactly that way (#614, after #574
found the eight-repo gap). A repository deliberately outside the pool is
named in `scripts/story-pool-allowlist.txt` with a comment saying why (the
org's `.github` profile repository is the one entry today).
`scripts/story-solicitation.test.mjs` covers every rule the script applies,
including that the candidate pool stays a superset of the numbers pool; a
constant change that breaks a fixture names the fixture to update.

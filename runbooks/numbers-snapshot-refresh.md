# Runbook: refreshing the stories page's "By the numbers" snapshot

The **Link check** CI step `node --test scripts/*.test.mjs` runs
`scripts/numbers-freshness.test.mjs`, a gate over the "By the numbers"
band on `stories/index.html` (issue #492 for the date half, #673 for the
figures half). That band is the site's quantified
social proof — human PR authors, merged PRs, public hives — hand-copied from
GitHub search and the public hub stats endpoint and headed
"Public data, as of `<Month D, YYYY>`". Nothing else on the site dates it, and it
rotted silently for eight weeks before the gate existed. The gate fails when the
"as of" date is missing, is not a real calendar date, is in the future, or is
older than 42 days, so a stale snapshot reds CI on `main` and on every PR until
the band is refreshed. It also fails when a displayed figure — any of the six
`<dd>` values or the proof note's per-repo counts — disagrees with the
measurement recorded in the band's own `Results:` comment lines, so a refresh
cannot re-date the heading and forget a figure, or inflate one past its
measurement (the same recorded-results pattern the homepage bands follow).

## Who refreshes it

Any maintainer (the `OWNERS` approvers). There is no scheduled reminder: the
failing gate on `main` is the alert, and this runbook is the procedure. Refresh
on a cadence that keeps the gate green — roughly every six weeks, with the
42-day window as the hard deadline. If the manual cadence repeatedly does not
hold, escalate the way the availability and link-rot alerts work: a scheduled
check that opens or comments on a tracking issue (option B of issue #492).

## How to refresh it

The queries are recorded next to the numbers themselves, in the HTML comments
inside the band's `<dl>`; this is the same procedure with the practical details
spelled out. The counting baseline is fixed at 2026-07-01 — keep it; the band
measures growth since that date, and rolling the baseline would silently reset
the pitch. The repo set is the eight Hive Commons repositories named in the
comments (`hive`, `docs`, `pluk`, `hotshot`, `promptargs`, `rationguard`,
`dibs`, `crux`).

1. **Merged PR totals per repo** — GitHub search for
   `repo:hivecommons/<repo> is:pr is:merged merged:>=2026-07-01` and read the
   result count, e.g.
   `gh api "search/issues?q=repo:hivecommons/hive+is:pr+is:merged+merged:%3E%3D2026-07-01&per_page=1" --jq .total_count`.
   The sum over the eight repos is the "merged PRs in those 8 repos" figure.
2. **Human PR authors per repo** — the same search, paginated, collecting every
   author whose account type is `User` (bots — `dependabot[bot]`,
   `github-actions[bot]`, `hivecommons-hive[bot]` and any other `[bot]` account —
   are excluded; agents pushing through the hive App author as a bot and do not
   count). The count per repo feeds the proof note under the stats; the count of
   distinct logins across all eight repos is the "across 8 Hive Commons repos"
   figure. Practical detail: GitHub search caps a single query at 1000 results,
   and `hivecommons/hive` merges thousands of PRs per month, so enumerate in
   `merged:YYYY-MM-DD..YYYY-MM-DD` buckets (a month or less each) and union the
   author sets.
3. **Hub stats** — `curl -s https://hive.hivecommons.dev/api/hub/stats`. Use the
   `hives` field for "public hives online" (the count of public hives in the
   hub's registry) plus `agents` and `prs`. Do not snapshot `online`: it counts
   hives connected at that instant and swings hour to hour — the registry count
   is the stable figure the band has always quoted.
4. **Edit `stories/index.html`** — update the `<h2 id="numbers-title">` heading
   date, the six `<dd>` values, the per-repo counts in the `proof-note`
   paragraph, and both halves of the two `<!-- Query: … -->` comments: the
   fetch timestamp (record the UTC moment you actually ran the queries, e.g.
   `on 2026-12-22T15:04Z`) and the `Results:` line, which records what each
   query actually returned in the `name -> N,NNN` / `per repo: hive N, docs N, …`
   shape the gate parses. The displayed figures must equal those recorded
   results exactly — the gate cross-checks every one of them.
5. **Verify and open a PR** — `node --test scripts/numbers-freshness.test.mjs`
   from the repository root must pass (it checks the heading date *and* that
   every displayed figure matches its recorded measurement), and the PR's CI
   run of `node --test scripts/*.test.mjs` confirms it against CI's clock, not
   yours.

## Notes

- The page's lede already concedes the live leaderboard is the source of truth;
  the snapshot is the curated, reviewed pitch, which is why it is refreshed by
  hand rather than generated.
- If a number looks wrong after a refresh (a count that dropped without a
  cause, a hive count that disagrees with the registry page at
  <https://hive.hivecommons.dev/>), re-run the query before publishing — the
  search API's `total_count` is exact, but a bucketed author enumeration that
  hit the 1000-result cap would silently undercount (see step 2). The gate
  cross-checks the display against the recorded `Results:` lines, so it catches
  a half-refreshed or inflated band, not a measurement that was itself wrong —
  recording what the query truly returned is still this runbook's job.

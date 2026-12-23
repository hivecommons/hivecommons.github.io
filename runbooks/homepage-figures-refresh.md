# Runbook: refreshing the homepage's proof figures

The homepage carries two hand-copied stats bands whose numbers are typed in by
hand with an "as of" date recorded in an HTML comment next to the figures:

- the **"Figures from Hive's own project"** band (`index.html`, the
  `<div class="proof">` with `aria-label="Figures from Hive's own project"`):
  merged pull requests in `hivecommons/hive`, median issue close time, and the
  month counting started;
- the **live-benchmarks teaser** (`index.html`, the
  `<dl class="stats benchmarks-stats">` in the `#benchmarks` section): agent
  pull requests measured, merged share, and hives reporting, quoted from the
  sibling `hivecommons/benchmarks` Pages site's data.

They drifted twice in three months (#313, then #513: "9,800+" displayed while
the real count was 15,572) because nothing owned the refresh and no gate read
the dates. `scripts/homepage-figures.test.mjs` now fails `node --test
scripts/*.test.mjs` on `main` and on every PR once either band's recorded
"As of" date passes a 42-day window (the same six-week window the stories
page's snapshot gate enforces), and also when a displayed figure no longer
matches the measurement recorded in its band's comment — so a refresh cannot
land with the comment updated but a figure forgotten, or a claim inflated past
its measurement. A red `test` job naming `homepage-figures` means one of those
two things; this runbook is the fix procedure.

## Who refreshes

Any maintainer — the `OWNERS` approvers; the red gate on `main` is the alert,
so no separate owner rotation or schedule exists. The target cadence is a
refresh roughly every six weeks, with the gate's 42-day window as the
deadline; refreshing opportunistically while already editing `index.html` is
fine and counts. There is deliberately no bot commit: the figures are
marketing claims on the site's front door, and a human signs off on each
refresh the same way a human signs off on every other content change.

## How to refresh the proof band

Run the two measurements the band's comment records, then update the comment
and the three `<dd>` figures together:

1. **Merged pull requests** (the count the comment records):

   ```sh
   gh api 'search/issues?q=repo:hivecommons/hive+is:pr+is:merged&per_page=1' --jq .total_count
   ```

   Display `Math.floor(n / 100) * 100` with a `+` (15,596 → "15,500+"); never
   round up past the measurement.

2. **Median issue close time** — the median of `closedAt - createdAt` over
   every closed issue in `hivecommons/hive`. With GraphQL (paginate
   `repository.issues(states: CLOSED)`, 100 nodes per page, and take the
   median of the per-issue differences; ~9,000 issues at the time of writing):

   ```graphql
   query($cursor: String) {
     repository(owner: "hivecommons", name: "hive") {
       issues(states: CLOSED, first: 100, after: $cursor,
              orderBy: {field: CREATED_AT, direction: ASC}) {
         pageInfo { hasNextPage endCursor }
         nodes { createdAt closedAt }
       }
     }
   }
   ```

   The REST equivalent (`GET /repos/hivecommons/hive/issues?state=closed`,
   filtering out entries with a `pull_request` key and following the `Link`
   header's cursor — the endpoint rejects deep `page=` offsets on a dataset
   this large) yields the same population. Display `Math.round(n)` whole hours
   (2.00 → "2 hours").

3. Update the comment's "As of" date to the measurement date, the recorded
   numbers, and the two `<dd>` figures. "counting since" is fixed history
   (April 2026) and does not move.

## How to refresh the benchmarks teaser

The band's comment names its source: the data index the sibling benchmarks
Pages site serves at /benchmarks/data/index.json (a project-site path — no
file in this tree), regenerated hourly. Quote the **author-role cells,
synthetic excluded** — the same derivation the comment records:

```sh
curl -s https://hivecommons.dev/benchmarks/data/index.json | python3 -c '
import json, sys
d = json.load(sys.stdin)
cells = [c for c in d["cells"] if c["role"] == "author" and not c["synthetic"]]
opened = sum(c["opened"] for c in cells)
merged = sum(c["merged"] for c in cells)
hives = len({c["hive_id"] for c in cells})
print(f"opened {opened}, merged {merged} ({round(100 * merged / opened)}%), hives {hives}")
'
```

(A plain `jq` works too: sum `.cells[] | select(.role == "author" and
(.synthetic | not))` over `.opened` and `.merged`, and count distinct
`.hive_id` in the same selection; the top-level `hive_count` includes
reviewer-only hives and is **not** the figure this band quotes.)

Display `Math.floor(opened / 500) * 500` with a `+` (15,151 → "15,000+"),
`Math.round(100 * merged / opened)` as a whole percent (86%), and the hive
count exact (25). The teaser is static on purpose — the live numbers live on
the benchmarks page — so this band is deliberately a conservative floor, not a
feed.

## After refreshing

Update both bands' comments in the same edit if both are due, commit with
`git commit -s`, and let CI confirm: `node --test
scripts/homepage-figures.test.mjs` re-runs the gate against the new dates and
figures. Nothing else on the site mirrors these numbers (checked: `llms.txt`
carries the adopters and integrations, not the figures), so a single
`index.html` edit is the whole change.

## If the manual cadence does not hold

The escalation recorded in #513 is the alert-issue pattern already used for
availability and link rot: a scheduled check that re-measures both bands from
their machine-readable sources (the search API and the benchmarks JSON) and
opens or comments on a tracking issue when they drift, leaving the edit itself
to a maintainer. File it as a follow-up issue referencing #513 rather than
extending this runbook.

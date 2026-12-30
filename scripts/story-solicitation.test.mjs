#!/usr/bin/env node
// Self-test for scripts/story-solicitation.mjs, the monthly step that keeps
// the /stories/ contributor-story pipeline fed (#493): the page's publishing
// machinery was finished and gated, but nothing asked anybody for a story, so
// the queue drained. Fixtures cover the candidate window (merged-at filter
// against updated-at, closed-unmerged, bots, already-carded handles), the
// scan's stop rule, the board body (candidates, empty month, adopters parsed
// and unreadable, truncation note), the two candidate pools (#574), the
// production-adopter parse of llms.txt, the pool's parity with the site's
// project listings (#614),
// the wiring of the job into links.yml, and the CLI end to end against a fake
// `gh` on PATH. Zero dependencies.
// Usage: node --test scripts/story-solicitation.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  BOARD_TITLE, CANDIDATE_REPOS, LOOKBACK_DAYS, MONTHLY_CRON, NUMBERS_REPOS, POOL_ALLOWLIST_PATH, STORY_FORM,
  boardBody, candidatesFrom, existingHandles, isBotAuthor, ownersHandles,
  productionAdopters, scanShouldStop, unscannedRepos, windowMerges, wiringProblems,
} from "./story-solicitation.mjs";
// The listing-surface parsers the pool parity check reuses — the same ones
// scripts/project-drift.mjs diffs the org's repositories against. It is a
// plain script with a guarded CLI, so importing it registers no tests.
import { cardNames, linkedRepoNames, llmsProjectNames, parseAllowlist } from "./project-drift.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const TOOL = join(HERE, "story-solicitation.mjs");
const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const DAY_MS = 24 * 3600 * 1000;
const NOW = Date.parse("2026-12-22T12:00:00Z");
const daysAgo = (d) => new Date(NOW - d * DAY_MS).toISOString();
const pr = (number, login, type, mergedDaysAgo, updatedDaysAgo) => ({
  number,
  user: { login, type },
  merged_at: mergedDaysAgo === null ? null : daysAgo(mergedDaysAgo),
  updated_at: daysAgo(updatedDaysAgo ?? mergedDaysAgo ?? 0),
  html_url: `https://github.com/hivecommons/hive/pull/${number}`,
});

test("fixture: the board's pool is the numbers pool plus the newer org repos (#574)", () => {
  assert.deepEqual(NUMBERS_REPOS, ["hive", "docs", "pluk", "hotshot", "promptargs", "rationguard", "dibs", "crux"],
    "the numbers pool is the eight repositories the stories page's figures count");
  for (const repo of NUMBERS_REPOS) {
    assert.ok(CANDIDATE_REPOS.includes(repo), `the board still scans numbers repo ${repo}: the board's pool is a superset, never a different set`);
  }
  for (const repo of ["quorum", "quorum-companion", "buzzsaw", "forager", "spektacular", "homebrew-hive", "benchmarks", "hivecommons.github.io", "colony"]) {
    assert.ok(CANDIDATE_REPOS.includes(repo), `the board scans ${repo}: merged work there puts its author on the board`);
  }
});

test("fixture: unscannedRepos flags listed projects the pool misses, names loosely and links exactly (#614)", () => {
  const pool = ["hive", "quorum-companion", "benchmarks"];
  // A project name matches its repository whatever casing, spacing or
  // separators either side uses, the same rule the drift check compares
  // listings with.
  assert.deepEqual(unscannedRepos({ names: ["Hive", "Quorum Companion"], links: [], pool }), [],
    "a listed project whose repository is in the pool is scanned");
  // colony's drift (#614): the card and the llms.txt bullet named a
  // repository the pool never scanned.
  assert.deepEqual(unscannedRepos({ names: ["colony"], links: ["colony"], pool }), ["colony"],
    "a listed project outside the pool is reported once");
  // A repository the surfaces link counts as listed even when no card names
  // it — benchmarks is linked from prose — and must be scanned too.
  assert.deepEqual(unscannedRepos({ names: [], links: ["buzzsaw"], pool }), ["buzzsaw"],
    "a linked repository outside the pool is reported");
  // The allowlist holds the deliberate exclusions, matched loosely for names
  // and exactly for links.
  assert.deepEqual(unscannedRepos({ names: ["Colony"], links: ["colony"], pool, allowlist: ["colony"] }), [],
    "an allowlisted repository is not a gap");
  // Defaults: no pool means CANDIDATE_REPOS, absent surfaces mean no gaps.
  assert.deepEqual(unscannedRepos({ names: ["colony"], links: [] }), [],
    "the default pool is CANDIDATE_REPOS, which scans colony");
  assert.deepEqual(unscannedRepos({ pool }), [],
    "absent surfaces are no gaps — the committed-tree test below keeps that from passing vacuously");
});

test("fixture: existingHandles reads one login per story-handle paragraph and nothing else", () => {
  const html = `
    <article class="story-card"><p class="story-handle"><img class="story-avatar" src="https://github.com/alice.png?size=96" alt="@alice"><a href="https://github.com/alice">@alice</a></p><h3>One</h3></article>
    <p>Read <a href="https://github.com/hivecommons/hive">hivecommons/hive</a> for context.</p>
    <article class="story-card"><p class="story-handle story-handle-x"><a href="https://github.com/Bob-99">@Bob-99</a></p><h3>Two</h3></article>
    <p class="story-handle">no link here</p>
    <article class="story-card"><p class="other"><a href="https://github.com/carol">@carol</a></p></article>`;
  assert.deepEqual([...existingHandles(html)], ["alice", "Bob-99"]);
  assert.deepEqual([...existingHandles("<p>no stories at all</p>")], []);
});

test("fixture: isBotAuthor drops bot accounts and deleted users, keeps humans", () => {
  assert.equal(isBotAuthor(null), true, "a PR with no author (deleted account) cannot be invited");
  assert.equal(isBotAuthor({}), true, "an author with no login cannot be invited");
  assert.equal(isBotAuthor({ login: "hivecommons-hive[bot]" }), true, "login suffix alone");
  assert.equal(isBotAuthor({ login: "github-actions", type: "Bot" }), true, "type alone");
  assert.equal(isBotAuthor({ login: "dependabot[bot]", type: "Bot" }), true);
  assert.equal(isBotAuthor({ login: "alice", type: "User" }), false);
  assert.equal(isBotAuthor({ login: "alice" }), false, "a missing type is not proof of a bot");
});

test("fixture: ownersHandles reads the people lists of an OWNERS file", () => {
  const owners = `# Prow OWNERS — comment
approvers:
  - clubanderson
  - kellyaa
reviewers:
  - clubanderson
  - kellyaa
labels:
  - not-a-person
options:
  auto_approve_unowned_subfolders: true
`;
  assert.deepEqual([...ownersHandles(owners)], ["clubanderson", "kellyaa"]);
  assert.deepEqual([...ownersHandles("approvers:\n  - only\n")], ["only"]);
  assert.deepEqual([...ownersHandles("no keys here\n")], []);
});

test("fixture: windowMerges keeps only merges inside the window, not closes or old merges", () => {
  const since = NOW - 45 * DAY_MS;
  const items = [
    pr(1, "alice", "User", 1),
    pr(2, "closedonly", "User", null, 3),
    pr(3, "ghostmerge", "User", 60, 1), // merged long ago, updated recently
    pr(4, "oldmerge", "User", 50),
  ];
  assert.deepEqual(windowMerges(items, since, "hive"), [
    { repo: "hive", login: "alice", type: "User", url: "https://github.com/hivecommons/hive/pull/1", merged_at: daysAgo(1) },
  ]);
  assert.deepEqual(windowMerges([], since, "docs"), []);
  assert.deepEqual(windowMerges(undefined, since, "docs"), [], "a missing page is no merges, not a crash");
});

test("fixture: the scan stops on an empty page or a page entirely older than the window", () => {
  const since = NOW - 45 * DAY_MS;
  assert.equal(scanShouldStop([], since), true, "empty page is the end of the listing");
  assert.equal(scanShouldStop(undefined, since), true, "a missing page is the end too");
  assert.equal(scanShouldStop([pr(1, "a", "User", 50)], since), true, "newest-updated page fully before the window");
  assert.equal(scanShouldStop([pr(1, "a", "User", 1), pr(2, "b", "User", 50)], since), true, "sorted desc, the last item decides");
  assert.equal(scanShouldStop([pr(1, "a", "User", 1)], since), false);
});

test("fixture: candidatesFrom drops bots and carded handles, dedupes across repos, and sorts by login", () => {
  const existing = new Set(["alice"]);
  const merges = [
    { repo: "hive", login: "zoe", type: "User", url: "u/zoe1", merged_at: daysAgo(2) },
    { repo: "pluk", login: "zoe", type: "User", url: "u/zoe2", merged_at: daysAgo(1) },
    { repo: "hive", login: "alice", type: "User", url: "u/alice", merged_at: daysAgo(1) },
    { repo: "hive", login: "hivecommons-hive[bot]", type: "Bot", url: "u/bot", merged_at: daysAgo(1) },
    { repo: "hive", login: "bob", type: "User", url: "u/bob", merged_at: daysAgo(3) },
    { repo: "hive", login: undefined, type: undefined, url: "u/ghost", merged_at: daysAgo(1) },
  ];
  assert.deepEqual(candidatesFrom(merges, existing), [
    { login: "bob", repos: ["hive"], evidence: "u/bob", merged_at: daysAgo(3) },
    { login: "zoe", repos: ["hive", "pluk"], evidence: "u/zoe1", merged_at: daysAgo(2) },
  ], "evidence is the first merge the newest-first scan saw; repos are sorted");
  assert.deepEqual(candidatesFrom(merges, new Set()).map((c) => c.login), ["alice", "bob", "zoe"], "no existing set keeps every human");
  assert.deepEqual(candidatesFrom([], existing), []);
});

test("fixture: productionAdopters reads the llms.txt adopters sentence, or reports it unreadable", () => {
  const llms = `# Hive Commons

Intro.

## Adopters

Hive runs in production at KubeStellar Console, tunaos.org and Project Bluefin;
other adopters are pre-production.

## Community

- list
`;
  assert.deepEqual(productionAdopters(llms), ["KubeStellar Console", "tunaos.org", "Project Bluefin"]);
  assert.deepEqual(productionAdopters("## Adopters\n\nHive runs in production at Acme Corp;\n"), ["Acme Corp"]);
  assert.equal(productionAdopters("## Adopters\n\nHive runs in production at Acme Corp. Other adopters are pre-production.\n"), null, "a period-terminated rephrase is null, not a guess");
  assert.equal(productionAdopters("## Adopters\n\nAdopters are listed elsewhere.\n"), null, "a rephrased sentence is null, not a guess");
  assert.equal(productionAdopters(""), null, "no llms.txt at all is null");
});

test("fixture: boardBody lists candidates with evidence, adopters, the form and the checklist", () => {
  const body = boardBody({
    candidates: [{ login: "bob", repos: ["hive", "pluk"], evidence: "https://github.com/hivecommons/hive/pull/9", merged_at: daysAgo(2) }],
    adopters: ["Acme Corp", "Example Ltd"],
    since: NOW - LOOKBACK_DAYS * DAY_MS,
    now: NOW,
    truncated: false,
  });
  assert.match(body, /## Contributors to invite/);
  assert.match(body, /\[bob\]\(https:\/\/github\.com\/bob\) — merged to `hive`, `pluk`: https:\/\/github\.com\/hivecommons\/hive\/pull\/9 \(merged 2026-12-20\)/);
  assert.match(body, new RegExp(`between 2026-11-07 and 2026-12-22`));
  assert.match(body, /Acme Corp, Example Ltd/);
  assert.match(body, new RegExp(STORY_FORM.replace(/\?/g, "\\?")));
  assert.match(body, /- \[ \] Invite the contributors above/);
  assert.ok(!body.includes("may be incomplete"), "no truncation note when the scan completed");
  assert.ok(!body.includes("nobody new this month"), "a candidate list suppresses the empty-month line");
});

test("fixture: boardBody handles an empty month, an unreadable adopters sentence and a truncated scan", () => {
  const base = { candidates: [], adopters: null, since: NOW - LOOKBACK_DAYS * DAY_MS, now: NOW };
  const empty = boardBody(base);
  assert.match(empty, /_\(nobody new this month/);
  assert.match(empty, /could not parse the adopters sentence/);
  const truncated = boardBody({ ...base, truncated: true });
  assert.match(truncated, /may be incomplete this month/);
  const defaults = boardBody({ ...base, adopters: [] });
  assert.match(defaults, new RegExp(`hivecommons/\\{${CANDIDATE_REPOS.join(", ")}\\}`), "the default candidate pool is the page's documented one");
  assert.match(defaults, /could not parse the adopters sentence/, "an empty adopters list falls back too");
});

const WIRED_YAML = `name: Link check

on:
  push:
    branches: [main]
  schedule:
    - cron: "17 9 * * 1"
    - cron: "43 */6 * * *"
    - cron: "${MONTHLY_CRON}"

jobs:
  story-solicitation:
    if: github.event_name == 'workflow_dispatch' || github.event_name == 'schedule' && github.event.schedule == '${MONTHLY_CRON}'
    runs-on: ubuntu-latest
    timeout-minutes: 15
    permissions:
      contents: read
      issues: write
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Refresh the contributor-story solicitation board
        env:
          GH_TOKEN: \${{ github.token }}
          GH_REPO: \${{ github.repository }}
        run: node scripts/story-solicitation.mjs
`;

test("fixture: a wired story-solicitation job passes; a dropped step, cron, permission or input is reported", () => {
  assert.deepEqual(wiringProblems(WIRED_YAML), []);
  assert.deepEqual(wiringProblems("name: x\njobs:\n  links:\n"), ["links.yml has no story-solicitation job to keep the /stories/ pipeline fed (#493)"]);
  const noRun = wiringProblems(WIRED_YAML.replace("        run: node scripts/story-solicitation.mjs\n", "        run: echo hi\n"));
  assert.deepEqual(noRun, ["the story-solicitation job does not run scripts/story-solicitation.mjs: the board goes stale and the story queue stays drained (#493)"]);
  const noPerm = wiringProblems(WIRED_YAML.replace("      issues: write\n", ""));
  assert.deepEqual(noPerm, ["the story-solicitation job grants no `issues: write` permission, so it cannot open or update the board issue"]);
  const noToken = wiringProblems(WIRED_YAML.replace("GH_TOKEN: \${{ github.token }}", "GH_TOKEN: x"));
  assert.deepEqual(noToken, ["the story-solicitation step does not pass GH_TOKEN: ${{ github.token }}, so its gh calls cannot authenticate"]);
  const noRepo = wiringProblems(WIRED_YAML.replace("GH_REPO: \${{ github.repository }}", "GH_REPO: hardcoded"));
  assert.deepEqual(noRepo, ["the story-solicitation step does not pass GH_REPO: ${{ github.repository }}, the repository whose board it updates"]);
  const noCron = wiringProblems(WIRED_YAML.replace(`    - cron: "${MONTHLY_CRON}"\n`, ""));
  assert.deepEqual(noCron, [`links.yml declares no schedule for the monthly board refresh (cron "${MONTHLY_CRON}")`]);
  const wrongIf = wiringProblems(WIRED_YAML.replace(`github.event.schedule == '${MONTHLY_CRON}'`, "github.event.schedule == '0 0 1 * *'"));
  assert.deepEqual(wrongIf, [`the story-solicitation job's if: does not select the monthly schedule (${MONTHLY_CRON}), so the board never refreshes`]);
});

test("CLI: scans the org repos through gh and opens or refreshes the board issue", () => {
  const bin = mkdtempSync(join(tmpdir(), "story-solicitation-"));
  const capture = join(bin, "body.md");
  try {
    // Fake `gh`: the hive repo returns two pages of pull requests (then empty),
    // the quorum-companion repo one merged pull request on page 1 (the
    // newer-repo half of the pool, #574), every other candidate repo an empty
    // first page; `gh issue list` answers from FAKE_BOARD/FAKE_BOARD_TITLE;
    // edit and create capture stdin.
    writeFileSync(join(bin, "gh"), `#!/bin/sh
BOARD_TITLE=\${BOARD_TITLE:-}
days() { date -u -d "@$(( \$(date -u +%s) - $1 * 86400 ))" +%Y-%m-%dT%H:%M:%SZ; }
case "$1" in
  api)
    case "$2" in
      repos/hivecommons/hive/pulls*)
        page="\${2##*page=}"
        if [ "$page" = 1 ]; then
          printf '[{"number":96,"user":{"login":"ghostmerge","type":"User"},"merged_at":"%s","updated_at":"%s","html_url":"https://github.com/hivecommons/hive/pull/96"},{"number":102,"user":{"login":"clubanderson","type":"User"},"merged_at":"%s","updated_at":"%s","html_url":"https://github.com/hivecommons/hive/pull/102"},{"number":101,"user":{"login":"newperson","type":"User"},"merged_at":"%s","updated_at":"%s","html_url":"https://github.com/hivecommons/hive/pull/101"},{"number":100,"user":{"login":"mendezr","type":"User"},"merged_at":"%s","updated_at":"%s","html_url":"https://github.com/hivecommons/hive/pull/100"},{"number":99,"user":{"login":"hivecommons-hive[bot]","type":"Bot"},"merged_at":"%s","updated_at":"%s","html_url":"https://github.com/hivecommons/hive/pull/99"},{"number":98,"user":{"login":"closedonly","type":"User"},"merged_at":null,"updated_at":"%s","html_url":"https://github.com/hivecommons/hive/pull/98"}]\\n' \\
            "$(days 60)" "$(days 0)" "$(days 2)" "$(days 2)" "$(days 1)" "$(days 1)" "$(days 2)" "$(days 2)" "$(days 2)" "$(days 2)" "$(days 3)"
        elif [ "$page" = 2 ]; then
          printf '[{"number":97,"user":{"login":"oldmerge","type":"User"},"merged_at":"%s","updated_at":"%s","html_url":"https://github.com/hivecommons/hive/pull/97"}]\\n' "$(days 50)" "$(days 50)"
        else
          printf '[]\\n'
        fi ;;
      repos/hivecommons/quorum-companion/pulls*)
        page="\${2##*page=}"
        if [ "$page" = 1 ]; then
          printf '[{"number":7,"user":{"login":"quorumnewcomer","type":"User"},"merged_at":"%s","updated_at":"%s","html_url":"https://github.com/hivecommons/quorum-companion/pull/7"}]\\n' "$(days 5)" "$(days 5)"
        else
          printf '[]\\n'
        fi ;;
      repos/hivecommons/*/pulls*) printf '[]\\n' ;;
      *) echo "unexpected gh api call: $*" >&2; exit 3 ;;
    esac ;;
  issue)
    case "$2" in
      list)
        if [ -n "\${FAKE_BOARD:-}" ]; then
          printf '[{"number":5,"title":"%s"}]\\n' "\${FAKE_BOARD_TITLE:-$BOARD_TITLE}"
        else
          printf '[]\\n'
        fi ;;
      edit|create) cat > "\${FAKE_CAPTURE:?}" ;;
      *) echo "unexpected gh issue call: $*" >&2; exit 3 ;;
    esac ;;
  *) echo "unexpected gh call: $*" >&2; exit 3 ;;
esac
`);
    chmodSync(join(bin, "gh"), 0o755);
    const run = (env) => spawnSync(process.execPath, [TOOL], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        GH_REPO: "hivecommons/hivecommons.github.io",
        BOARD_TITLE,
        FAKE_CAPTURE: capture,
        ...env,
      },
    });

    // The real stories page and OWNERS are read from the tree: mendezr has a
    // card there and clubanderson sits in OWNERS, so only newperson (from
    // hive, in the numbers pool) and quorumnewcomer (from quorum-companion,
    // in the newer-repo half of the pool) survive the window, bot, unmerged,
    // carded and maintainer filters.
    const created = run({});
    assert.equal(created.status, 0, created.stdout + created.stderr);
    assert.match(created.stdout, /story-solicitation: 2 candidates to invite; board opened/);
    const body = readFileSync(capture, "utf8");
    assert.match(body, /\[newperson\]\(https:\/\/github\.com\/newperson\)/);
    assert.match(body, /pull\/101/);
    assert.match(body, /\[quorumnewcomer\]\(https:\/\/github\.com\/quorumnewcomer\)/, "an author who merged only in a newer-repo pool repo reaches the board (#574)");
    assert.match(body, /quorum-companion\/pull\/7/);
    assert.ok(!body.includes("mendezr"), "a handle with a story card is not a candidate");
    assert.ok(!body.includes("clubanderson"), "the OWNERS maintainers are not candidates");
    assert.ok(!body.includes("hivecommons-hive"), "bots are not candidates");
    assert.ok(!body.includes("ghostmerge") && !body.includes("oldmerge") && !body.includes("closedonly"), "old merges and closes are not candidates");
    assert.match(body, /KubeStellar Console, Project Bluefin/);
    assert.ok(!body.includes("tunaos.org"), "an adopter whose deployment ended is not invited as a production adopter");

    const refreshed = run({ FAKE_BOARD: 1 });
    assert.equal(refreshed.status, 0, refreshed.stdout + refreshed.stderr);
    assert.match(refreshed.stdout, /board refreshed on #5/);

    const mismatched = run({ FAKE_BOARD: 1, FAKE_BOARD_TITLE: "a different open issue" });
    assert.equal(mismatched.status, 0, mismatched.stdout + mismatched.stderr);
    assert.match(mismatched.stdout, /board opened/, "an open issue with another title does not receive the board");

    assert.equal(run({ GH_REPO: "" }).status, 2);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("committed tree: the board's pool covers every project the site lists (#614)", () => {
  // The same surfaces scripts/project-drift.mjs diffs against the org's
  // repositories: the carousel page, the homepage and integration chips for
  // links, llms.txt for names and links.
  const pages = ["index.html", "projects/index.html", "integrations/index.html"];
  const html = pages.map((p) => readFileSync(join(ROOT, p), "utf8")).join("\n");
  const llms = readFileSync(join(ROOT, "llms.txt"), "utf8");
  const names = [...cardNames(readFileSync(join(ROOT, "projects", "index.html"), "utf8")), ...llmsProjectNames(llms)];
  const links = linkedRepoNames(html, llms);
  // A surface that stopped parsing would clear the parity vacuously, the way
  // a dead listing surface would clear the drift check; the drift job fails
  // loudly on the same condition.
  assert.ok(names.length >= 13, `the project surfaces parsed only ${names.length} names: the #projects carousel or llms.txt's ## Projects no longer parses`);
  assert.ok(links.has("hive"), "the surfaces still link the org's repositories");
  const allowlist = parseAllowlist(readFileSync(join(ROOT, POOL_ALLOWLIST_PATH), "utf8"));
  assert.deepEqual(unscannedRepos({ names, links, allowlist }), [],
    "a repository the site lists as a project is outside the board's pool (CANDIDATE_REPOS in scripts/story-solicitation.mjs): add it there in the same change as the listing, or to scripts/story-pool-allowlist.txt with a comment saying why it stays out");
});

test("links.yml: the story-solicitation job runs the tool with the schedule, permissions and inputs it needs", () => {
  assert.deepEqual(wiringProblems(readFileSync(WORKFLOW, "utf8")), [],
    "the story-solicitation wiring in .github/workflows/links.yml drifted; update the workflow or scripts/story-solicitation.mjs's wiringProblems");
});

test("committed tree: the stories page's carded handles, the OWNERS roster and llms.txt's adopters are readable", () => {
  const handles = existingHandles(readFileSync(join(ROOT, "stories", "index.html"), "utf8"));
  for (const handle of ["hanthor", "Danathar", "mendezr"]) {
    assert.ok(handles.has(handle), `the ${handle} story card is still readable as an existing handle`);
  }
  const owners = ownersHandles(readFileSync(join(ROOT, "OWNERS"), "utf8"));
  assert.ok(owners.size > 0, "the OWNERS roster is still readable as the maintainer exclusion");
  // Pins the llms.txt wording the parser reads: a rephrase must update the
  // parser (or fall back knowingly), not silently drop the adopter section.
  assert.deepEqual(productionAdopters(readFileSync(join(ROOT, "llms.txt"), "utf8")),
    ["KubeStellar Console", "Project Bluefin"]);
});

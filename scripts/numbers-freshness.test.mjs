#!/usr/bin/env node
// Staleness gate for the "By the numbers" snapshot band on /stories/. The band is
// the site's quantified social proof, hand-copied from GitHub search and the public
// hub stats endpoint and headed "Public data, as of <Month D, YYYY>" — a snapshot
// with no owner rots silently (it sat eight weeks stale while every other
// date-sensitive artifact here is gated: security.txt's Expires, the Pages deploy,
// the scheduled workflows). This gate reads that heading and fails while there is
// still time to refresh: the date must be a real calendar date, not in the future,
// and no older than MAX_STALE_DAYS, so a stale snapshot reds `node --test` on every
// PR and on main until someone re-runs the queries in
// runbooks/numbers-snapshot-refresh.md.
//
// The date is only half the gate (#673): each of the band's two query comments
// records its results ("merged PRs -> 16,388", "per repo: hive 38, …") the way
// the homepage bands do (scripts/homepage-figures.test.mjs, #513), and every
// displayed figure — the six <dd> values and the proof note's per-repo counts —
// must equal what its comment records, so a refresh that re-dates the heading
// but forgets a figure, or inflates one past its measurement, cannot ship green
// for another 42 days. Each rule has a fixture self-test. Zero dependencies.
// Usage: node --test scripts/numbers-freshness.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lineOf } from "./html-pages.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const STORIES_PAGE = join(ROOT, "stories", "index.html");

const DAY_MS = 24 * 60 * 60 * 1000;
// Six weeks: the cadence the runbook asks for, with slack for a missed week.
export const MAX_STALE_DAYS = 42;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const RUNBOOK = "runbooks/numbers-snapshot-refresh.md";

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3];
  }
  return out;
}

// The <h2> whose id is "numbers-title", as { line, text }, or null when absent.
export function numbersHeading(html) {
  for (const m of html.matchAll(/<h2\b([^>]*)>([\s\S]*?)<\/h2>/gi)) {
    if (attrs(m[1]).id !== "numbers-title") continue;
    return { line: lineOf(html, m.index), text: m[2].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim() };
  }
  return null;
}

// The "as of <Month D, YYYY>" date in heading text, as a UTC-midnight Date, or null
// when the text carries no date in that exact shape (the gate pins the format, so a
// reworded heading fails loudly instead of passing vacuously).
export function asOfDate(text) {
  const m = new RegExp(`\\bas of (${MONTHS.join("|")}) (\\d{1,2}), (\\d{4})\\b`).exec(text);
  if (!m) return null;
  const [, month, day, year] = m;
  const d = new Date(Date.UTC(Number(year), MONTHS.indexOf(month), Number(day)));
  // A real calendar date: February 30 rolls over to March, and so on.
  if (d.getUTCFullYear() !== Number(year) || d.getUTCMonth() !== MONTHS.indexOf(month) || d.getUTCDate() !== Number(day)) return null;
  return d;
}

// Whole calendar days from a UTC-midnight `from` to `now`'s UTC date (negative
// when `from` is ahead), so "exactly 42 days old" does not depend on the hour CI runs.
export function calendarDays(from, now) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((today - from.getTime()) / DAY_MS);
}

// Problems for the page's html at `now`; empty means the snapshot is fresh.
export function check(html, now) {
  const problems = [];
  const found = [...html.matchAll(/<h2\b([^>]*)>([\s\S]*?)<\/h2>/gi)].filter((m) => attrs(m[1]).id === "numbers-title");
  if (found.length !== 1) {
    problems.push(`expected exactly one <h2 id="numbers-title"> heading, found ${found.length}`);
    return problems;
  }
  const heading = numbersHeading(html);
  const d = asOfDate(heading.text);
  if (!d) {
    problems.push(`the numbers heading (line ${heading.line}) carries no "as of <Month D, YYYY>" date: ${JSON.stringify(heading.text)}`);
    return problems;
  }
  const days = calendarDays(d, now);
  if (days < 0) problems.push(`the numbers snapshot is dated ${d.toISOString().slice(0, 10)}, which is in the future — a typo or a bad paste`);
  else if (days > MAX_STALE_DAYS) problems.push(`the numbers snapshot is ${days} days stale (> ${MAX_STALE_DAYS}) — re-run the queries in ${RUNBOOK} and republish the band`);
  return problems;
}

// --- figure consistency (#673) -------------------------------------------------
//
// The staleness rules above verify only the heading date; this half stops what
// the date gate cannot see: a refresh that re-dates the heading and forgets a
// <dd>, or inflates one past its measurement. The band's two query comments
// record their results (the same recorded-measurement pattern
// scripts/homepage-figures.test.mjs enforces on index.html's bands), and every
// displayed figure must equal what its comment records: the six <dd> values,
// the proof note's per-repo counts, and the "in hivecommons/hive" figure
// against the per-repo hive count.

const parseCount = (s) => Number(String(s).replace(/,/g, ""));
const fmtCount = (n) => n.toLocaleString("en-US");
// Comma-grouped whole numbers only: "16,388" and "40" pass, "16388", "40+" and
// "lots" fail loudly instead of being read as a count they are not.
const NUMBER_RE = /^\d{1,3}(,\d{3})*$/;

// The <dd> values of the stories band, keyed by their exact <dt> label — pinned
// the way the homepage gate pins its labels, so a reworded row fails loudly
// instead of passing vacuously.
export function storyStatsByLabel(bandHtml) {
  const out = {};
  for (const m of bandHtml.matchAll(/<div><dt>([^<]+)<\/dt><dd>([^<]*)<\/dd><\/div>/g)) out[m[1].trim()] = m[2].trim();
  return out;
}

// The "repo count, repo count, …" pairs in text, as a { repo: count } map, or
// null when text carries no such list.
export function repoCountList(text) {
  const m = /([a-z][a-z0-9-]* \d+(?:,\d{3})*(?:,\s*[a-z][a-z0-9-]* \d+(?:,\d{3})*)+)/.exec(text);
  if (!m) return null;
  const out = {};
  for (const p of m[1].matchAll(/([a-z][a-z0-9-]*) (\d+(?:,\d{3})*)/g)) out[p[1]] = parseCount(p[2]);
  return out;
}

// The per-repo author counts recorded after "per repo:" in the GitHub-search
// comment, or null when the comment carries no such list.
export function recordedPerRepo(comment) {
  const at = comment.indexOf("per repo:");
  return at < 0 ? null : repoCountList(comment.slice(at + "per repo:".length));
}

// The per-repo counts the proof note displays ("Repo human contributor counts
// since …: hive 38, docs 9, …"), as a { repo: count } map, or null when the
// note or its list is missing.
export function proofNoteCounts(html) {
  const m = /<p class="proof-note">([\s\S]*?)<\/p>/.exec(html);
  if (!m) return null;
  return repoCountList(m[1].split("<")[0]); // the counts sit before the note's links
}

// One displayed row checked against its recorded measurement: the <dd> must be
// a comma-grouped whole number equal to the measurement — display the recorded
// count exactly, never round up past it.
function rowProblems(stats, label, recorded) {
  const shown = stats[label];
  if (shown === undefined) return [`the band lost its "${label}" row`];
  if (!NUMBER_RE.test(shown)) return [`"${label}" must display a comma-grouped whole number, found ${JSON.stringify(shown)}`];
  if (recorded === undefined) return [];
  return parseCount(shown) === recorded
    ? []
    : [`"${label}" displays ${shown} but its comment records ${fmtCount(recorded)}: display the recorded count exactly (never round up past the measurement)`];
}

// The six displayed figures, by the comment that records each measurement: the
// GitHub-search comment carries the merged-PR total, the cross-repo author
// count and the per-repo breakdown; the hub-stats comment the three endpoint
// cells. The "in hivecommons/hive" figure comes from the per-repo breakdown.
const GITHUB_ROWS = [
  "merged PRs in those 8 repos since 2026-07-01, including agent-authored work",
  "human PR authors across 8 Hive Commons repos since 2026-07-01",
];
const HUB_ROWS = [
  ["public hives online from the hub stats endpoint", /hives -> (\d+(?:,\d{3})*)/, "hives"],
  ["agents reported by the public hub stats endpoint", /agents -> (\d+(?:,\d{3})*)/, "agents"],
  ["PRs reported by the public hub stats endpoint", /prs -> (\d+(?:,\d{3})*)/, "prs"],
];

// Problems for the page's html when a displayed figure disagrees with the
// measurement its comment records; empty means the band is self-consistent.
export function figuresProblems(html) {
  const problems = [];
  const band = /<dl class="stats story-stats">([\s\S]*?)<\/dl>/.exec(html);
  if (!band) return ["the page carries no <dl class=\"stats story-stats\"> numbers band — the figures gate cannot read it"];
  const stats = storyStatsByLabel(band[1]);
  const comments = [...band[1].matchAll(/<!--([\s\S]*?)-->/g)].map((m) => m[1]);
  const github = comments.find((c) => c.includes("is:pr is:merged")) ?? null;
  const hub = comments.find((c) => c.includes("/api/hub/stats")) ?? null;
  if (!github) problems.push('the band lost its GitHub-search query comment (the one carrying "is:pr is:merged")');
  if (!hub) problems.push('the band lost its hub-stats query comment (the one carrying "/api/hub/stats")');
  for (const [comment, name] of [[github, "GitHub-search"], [hub, "hub-stats"]]) {
    if (comment && !comment.includes(RUNBOOK)) problems.push(`the ${name} query comment does not point at ${RUNBOOK}`);
  }

  let perRepo = null;
  if (github) {
    const merged = /merged PRs -> (\d+(?:,\d{3})*)/.exec(github);
    const across = /human PR authors across the 8 repos -> (\d+(?:,\d{3})*)/.exec(github);
    perRepo = recordedPerRepo(github);
    if (!merged) problems.push('the GitHub-search comment does not record the merged-PR total ("merged PRs -> N,NNN")');
    if (!across) problems.push('the GitHub-search comment does not record the cross-repo author count ("human PR authors across the 8 repos -> N")');
    if (!perRepo) problems.push('the GitHub-search comment does not record the per-repo author counts ("per repo: hive N, docs N, …")');
    problems.push(...rowProblems(stats, GITHUB_ROWS[0], merged ? parseCount(merged[1]) : undefined));
    problems.push(...rowProblems(stats, GITHUB_ROWS[1], across ? parseCount(across[1]) : undefined));
    if (perRepo) {
      if (perRepo.hive === undefined) problems.push('the per-repo counts in the GitHub-search comment do not name "hive"');
      else problems.push(...rowProblems(stats, "human PR authors in hivecommons/hive since 2026-07-01", perRepo.hive));
    }
  }

  if (hub) {
    for (const [label, re, name] of HUB_ROWS) {
      const m = re.exec(hub);
      if (!m) problems.push(`the hub-stats comment does not record the ${name} count ("${name} -> N")`);
      problems.push(...rowProblems(stats, label, m ? parseCount(m[1]) : undefined));
    }
  }

  const note = proofNoteCounts(html);
  if (!note) {
    problems.push('the band lost its proof note, or the note carries no "repo N, repo N, …" per-repo counts');
  } else if (perRepo) {
    const recorded = Object.keys(perRepo);
    const shown = Object.keys(note);
    if (recorded.join(",") !== shown.join(",")) {
      problems.push(`the proof note lists repos [${shown.join(", ")}] but the GitHub-search comment records [${recorded.join(", ")}]`);
    } else {
      for (const repo of recorded) {
        if (note[repo] !== perRepo[repo]) {
          problems.push(`the proof note displays ${repo} ${fmtCount(note[repo])} but the GitHub-search comment records ${fmtCount(perRepo[repo])}`);
        }
      }
    }
  }
  return problems;
}

// --- fixture self-tests ------------------------------------------------------

const NOW = new Date("2026-12-22T12:00:00Z");

function page({ heading = "Public data, as of December 22, 2026" } = {}) {
  return `<html><body><section aria-labelledby="numbers-title"><div class="band-head">\n<h2 id="numbers-title">${heading}</h2>\n</div></section></body></html>`;
}

test("fixture: a fresh snapshot passes, at the limit and one day past it", () => {
  assert.deepEqual(check(page(), NOW), []);
  assert.deepEqual(check(page({ heading: "Public data, as of November 10, 2026" }), NOW), []); // exactly 42 calendar days
  assert.match(check(page({ heading: "Public data, as of November 9, 2026" }), NOW).join("\n"), /43 days stale/);
});

test("fixture: a missing, duplicated or extra numbers heading is reported", () => {
  assert.match(check(page({ heading: "Public data" }).replace(' id="numbers-title"', ""), NOW).join("\n"), /found 0/);
  const two = `${page()}\n<h2 id="numbers-title">Public data, as of December 22, 2026</h2>`;
  assert.match(check(two, NOW).join("\n"), /found 2/);
  assert.equal(numbersHeading(page()).text, "Public data, as of December 22, 2026");
  assert.equal(numbersHeading(page().replace(' id="numbers-title"', ' class="x"')), null);
});

test("fixture: a reworded heading without a parsable date is reported, not passed vacuously", () => {
  for (const bad of ["Public data", "Public data, as of Dec 22, 2026", "Public data, as of 2026-12-22", "Public data, as of December 2026"]) {
    assert.match(check(page({ heading: bad }), NOW).join("\n"), /carries no "as of/, bad);
    assert.equal(asOfDate(bad), null, bad);
  }
});

test("fixture: an impossible calendar date is reported", () => {
  assert.equal(asOfDate("Public data, as of February 30, 2027"), null);
  assert.match(check(page({ heading: "Public data, as of February 30, 2027" }), NOW).join("\n"), /carries no "as of/);
  assert.deepEqual(asOfDate("Public data, as of February 29, 2028"), new Date(Date.UTC(2028, 1, 29)));
});

test("fixture: a future date is reported", () => {
  assert.match(check(page({ heading: "Public data, as of January 1, 2027" }), NOW).join("\n"), /in the future/);
});

test("fixture: single-quoted ids and nested markup are read like the committed shape", () => {
  const single = page().replace('id="numbers-title"', "id='numbers-title'");
  assert.deepEqual(check(single, NOW), []);
  const nested = page({ heading: 'Public data, as of <em>December 22, 2026</em>' });
  assert.deepEqual(check(nested, NOW), []);
});

// A band in the committed shape: two query comments that record their results,
// six <dd> rows, and a proof note whose per-repo counts repeat the breakdown.
const BAND = `<dl class="stats story-stats">
  <!-- Query: GraphQL search issueCount for repo:hivecommons/{hive,docs,pluk,hotshot,promptargs,rationguard,dibs,crux} is:pr is:merged merged:>=2026-07-01, run on 2026-12-22T15:04Z; author breakdown of the same set excluding Bot authors.
       Results: merged PRs -> 16,388; human PR authors across the 8 repos -> 40; per repo: hive 38, docs 9, pluk 10, hotshot 8, promptargs 7, rationguard 8, dibs 7, crux 6.
       Refresh procedure and owner: ${RUNBOOK}; scripts/numbers-freshness.test.mjs cross-checks the band's <dd> values and the proof note against these results. -->
  <div><dt>human PR authors across 8 Hive Commons repos since 2026-07-01</dt><dd>40</dd></div>
  <div><dt>human PR authors in hivecommons/hive since 2026-07-01</dt><dd>38</dd></div>
  <div><dt>merged PRs in those 8 repos since 2026-07-01, including agent-authored work</dt><dd>16,388</dd></div>
  <!-- Query: curl -s https://hive.hivecommons.dev/api/hub/stats on 2026-12-22T15:04Z; "hives" is the public-registry count, "online" is a live gauge and is not snapshotted.
       Results: hives -> 26, agents -> 122, prs -> 569.
       Refresh procedure and owner: ${RUNBOOK}. -->
  <div><dt>public hives online from the hub stats endpoint</dt><dd>26</dd></div>
  <div><dt>agents reported by the public hub stats endpoint</dt><dd>122</dd></div>
  <div><dt>PRs reported by the public hub stats endpoint</dt><dd>569</dd></div>
</dl>
<p class="proof-note">Repo human contributor counts since 2026-07-01: hive 38, docs 9, pluk 10, hotshot 8, promptargs 7, rationguard 8, dibs 7, crux 6. <a href="https://example.com/">leaderboard</a></p>`;

test("fixture: a self-consistent band passes the figures gate", () => {
  assert.deepEqual(figuresProblems(BAND), []);
});

test("fixture: a half-refreshed band — comment moved, display forgotten — fails", () => {
  // The comment was refreshed with a new measurement; the <dd> was not.
  const refreshed = BAND.replace("merged PRs -> 16,388", "merged PRs -> 18,334").replace("docs 9", "docs 11");
  const problems = figuresProblems(refreshed).join("\n");
  assert.match(problems, /"merged PRs in those 8 repos[^"]*" displays 16,388 but its comment records 18,334/);
  assert.match(problems, /the proof note displays docs 9 but the GitHub-search comment records 11/);
});

test("fixture: an inflated figure fails", () => {
  const inflated = figuresProblems(BAND.replace("<dd>122</dd>", "<dd>150</dd>")).join("\n");
  assert.match(inflated, /"agents reported[^"]*" displays 150 but its comment records 122/);
  // The hive figure and the per-repo breakdown must agree with each other too.
  const split = figuresProblems(BAND.replace("per repo: hive 38", "per repo: hive 37")).join("\n");
  assert.match(split, /"human PR authors in hivecommons\/hive[^"]*" displays 38 but its comment records 37/);
});

test("fixture: a malformed or missing display is reported, not crashed on", () => {
  for (const bad of ["16,400+", "16388", "lots", ""]) {
    assert.match(figuresProblems(BAND.replace("<dd>16,388</dd>", `<dd>${bad}</dd>`)).join("\n"), /must display a comma-grouped whole number/, bad);
  }
  assert.match(figuresProblems(BAND.replace('<div><dt>public hives online from the hub stats endpoint</dt><dd>26</dd></div>\n', "")).join("\n"), /lost its "public hives online/);
  assert.deepEqual(figuresProblems("<html></html>"), ['the page carries no <dl class="stats story-stats"> numbers band — the figures gate cannot read it']);
});

test("fixture: a comment that lost its results or its runbook pointer fails", () => {
  const noResults = BAND.replace("Results: hives -> 26, agents -> 122, prs -> 569.", "Results: not recorded.");
  const problems = figuresProblems(noResults).join("\n");
  assert.match(problems, /does not record the hives count/);
  assert.match(problems, /does not record the agents count/);
  assert.match(problems, /does not record the prs count/);
  const noGitHubResults = BAND.replace("Results: merged PRs -> 16,388; human PR authors across the 8 repos -> 40; per repo: hive 38, docs 9, pluk 10, hotshot 8, promptargs 7, rationguard 8, dibs 7, crux 6.", "Results: not recorded.");
  const githubProblems = figuresProblems(noGitHubResults).join("\n");
  assert.match(githubProblems, /does not record the merged-PR total/);
  assert.match(githubProblems, /does not record the cross-repo author count/);
  assert.match(githubProblems, /does not record the per-repo author counts/);
  const noBreakdown = BAND.replace("per repo: hive 38, docs 9, pluk 10, hotshot 8, promptargs 7, rationguard 8, dibs 7, crux 6.", "per repo: not recorded.");
  assert.match(figuresProblems(noBreakdown).join("\n"), /does not record the per-repo author counts/);
  const noHive = BAND.replace("per repo: hive 38, docs 9", "per repo: docs 9");
  assert.match(figuresProblems(noHive).join("\n"), /do not name "hive"/);
  const noRunbook = figuresProblems(BAND.replaceAll(RUNBOOK, "nowhere")).join("\n");
  assert.match(noRunbook, /the GitHub-search query comment does not point at/);
  assert.match(noRunbook, /the hub-stats query comment does not point at/);
  const noComment = figuresProblems(BAND.replace(/<!-- Query: curl[\s\S]*?-->/, "")).join("\n");
  assert.match(noComment, /lost its hub-stats query comment/);
  const noGitHubComment = figuresProblems(BAND.replace(/<!-- Query: GraphQL[\s\S]*?-->/, "")).join("\n");
  assert.match(noGitHubComment, /lost its GitHub-search query comment/);
  const noNote = figuresProblems(BAND.replace(/<p class="proof-note">[\s\S]*?<\/p>/, "")).join("\n");
  assert.match(noNote, /lost its proof note/);
  // A per-repo list that shrank in the note but not the comment fails on the repo set.
  const dropped = figuresProblems(BAND.replace("dibs 7, crux 6. <a", "dibs 7. <a")).join("\n");
  assert.match(dropped, /the proof note lists repos \[[^\]]*\] but the GitHub-search comment records \[[^\]]*crux[^\]]*\]/);
});

// --- live check --------------------------------------------------------------

test("stories/index.html: the numbers snapshot is dated within the freshness window", () => {
  assert.deepEqual(check(readFileSync(STORIES_PAGE, "utf8"), new Date()), [], "refresh the numbers band per " + RUNBOOK);
});

test("stories/index.html: every figure in the numbers band matches its recorded measurement", () => {
  assert.deepEqual(figuresProblems(readFileSync(STORIES_PAGE, "utf8")), [], "a displayed figure disagrees with the measurement its comment records — refresh the whole band per " + RUNBOOK);
});

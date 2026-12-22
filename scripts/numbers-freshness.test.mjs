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
// runbooks/numbers-snapshot-refresh.md. Each rule has a fixture self-test. Zero
// dependencies. Usage: node --test scripts/numbers-freshness.test.mjs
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

// --- live check --------------------------------------------------------------

test("stories/index.html: the numbers snapshot is dated within the freshness window", () => {
  assert.deepEqual(check(readFileSync(STORIES_PAGE, "utf8"), new Date()), [], "refresh the numbers band per " + RUNBOOK);
});

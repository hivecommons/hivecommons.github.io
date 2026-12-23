#!/usr/bin/env node
// Static gate for the homepage's two hand-copied stats bands (#513, the
// recurrence of #313). The "Figures from Hive's own project" band and the
// live-benchmarks teaser carry numbers typed in by hand with an "as of" date
// in an HTML comment; nothing else reads them, so they drifted twice in three
// months (9,800+ displayed while the real count was 15,572). This gate fails
// when either band's recorded date is missing, is not a real calendar date, is
// in the future, or is older than 42 days — the same six-week window the
// stories page's snapshot gate enforces, so one site-wide rule covers every
// hand-copied number — and when a displayed figure no longer matches the
// measurement recorded in its band's comment (a refreshed comment with a
// forgotten <dd>, or an inflated claim), so a refresh cannot land half-done.
// The refresh procedure and owner live in runbooks/homepage-figures-refresh.md,
// which each band's comment must name. Each rule has a fixture self-test.
// Zero dependencies. Usage: node --test scripts/homepage-figures.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lineOf } from "./html-pages.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const HOMEPAGE = readFileSync(join(ROOT, "index.html"), "utf8");

const RUNBOOK = "runbooks/homepage-figures-refresh.md";
const DAY_MS = 24 * 60 * 60 * 1000;
// Six weeks, the window #513 proposes and the stories page's snapshot gate
// already enforces: one site-wide rule for hand-copied numbers.
export const MAX_AGE_DAYS = 42;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DATE_RE = /As of (\d{4})-(\d{2})-(\d{2})/;

// A real calendar date: the regex matched, the components form a date Date
// round-trips (so 2026-02-31 is rejected), and it is not in the future.
export function dateProblems(dateText, now) {
  const m = DATE_RE.exec(dateText);
  if (!m) return [`no "As of YYYY-MM-DD" measurement date in ${JSON.stringify(dateText.slice(0, 80))}`];
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) {
    return [`"As of ${m[0].slice(6)}" is not a real calendar date`];
  }
  const problems = [];
  if (t.getTime() > now.getTime()) problems.push(`"As of ${m[0].slice(6)}" is in the future`);
  const ageDays = (now.getTime() - t.getTime()) / DAY_MS;
  if (ageDays > MAX_AGE_DAYS) {
    problems.push(`"As of ${m[0].slice(6)}" is ${Math.floor(ageDays)} days old (limit ${MAX_AGE_DAYS}): refresh the band per ${RUNBOOK}`);
  }
  return problems;
}

// The <dd> values of a stats band, keyed by their <dt> label.
export function statsByLabel(bandHtml) {
  const out = {};
  for (const m of bandHtml.matchAll(/<div><dt>([^<]+)<\/dt><dd>([^<]*)<\/dd><\/div>/g)) out[m[1].trim()] = m[2].trim();
  return out;
}

const parseCount = (s) => Number(String(s).replace(/,/g, ""));

// Rules for the "Figures from Hive's own project" band: the displayed figures
// must be the recorded measurements rounded the way the band displays them —
// merged PRs down to the hundreds with a "+", the median close time to the
// nearest whole hour — so a comment refreshed without its <dd> (or a claim
// inflated past its measurement) fails instead of shipping.
export function proofBandProblems({ comment, stats, now }) {
  const problems = [...dateProblems(comment, now)];
  if (!comment.includes(RUNBOOK)) problems.push(`the band's comment does not point at ${RUNBOOK}`);
  const measured = /Merged PRs:.*?-> ([\d,]+)\./.exec(comment);
  const median = /-> ([\d.]+) hours/.exec(comment);
  if (!measured) problems.push('the comment does not record the merged-PR measurement ("Merged PRs: … -> N,NNN.")');
  if (!median) problems.push('the comment does not record the median close time ("… -> N.NN hours.")');
  const shownMerged = /^([\d,]+)\+$/.exec(stats["merged pull requests"] ?? "");
  if (!shownMerged) {
    problems.push(`"merged pull requests" must display a floor claim like "15,500+", found ${JSON.stringify(stats["merged pull requests"])}`);
  } else if (measured) {
    const recorded = parseCount(measured[1]);
    const shown = parseCount(shownMerged[1]);
    if (shown !== Math.floor(recorded / 100) * 100) {
      problems.push(`"merged pull requests" displays ${shownMerged[1]}+ but the comment records ${measured[1]}: display Math.floor(n / 100) * 100 with a "+" (never round up past the measurement)`);
    }
  }
  const shownMedian = /^(\d+) hours?$/.exec(stats["median issue close time"] ?? "");
  if (!shownMedian) {
    problems.push(`"median issue close time" must display a whole-hour claim like "2 hours", found ${JSON.stringify(stats["median issue close time"])}`);
  } else if (median) {
    if (Number(shownMedian[1]) !== Math.round(Number(median[1]))) {
      problems.push(`"median issue close time" displays ${shownMedian[1]} hours but the comment records ${median[1]}: display Math.round(n)`);
    }
  }
  const since = /^([A-Z][a-z]+) (\d{4})$/.exec(stats["counting since"] ?? "");
  if (!since || !MONTHS.includes(since[1])) {
    problems.push(`"counting since" must display a "Month YYYY" with a real month name, found ${JSON.stringify(stats["counting since"])}`);
  } else {
    const t = new Date(Date.UTC(Number(since[2]), MONTHS.indexOf(since[1]), 1));
    if (t.getTime() > now.getTime()) problems.push(`"counting since ${since[0]}" is in the future`);
  }
  return problems;
}

// Rules for the live-benchmarks teaser: its comment records the author-role,
// synthetic-excluded cells of /benchmarks/data/index.json, and the displayed
// figures must be those measurements the way the band displays them — opened
// PRs floored to the hundreds-with-+ (the band floors to 500: 15,151 ->
// "15,000+"), the merged share rounded to a whole percent, and the hive count
// exact.
export function benchmarksBandProblems({ comment, stats, now }) {
  const problems = [...dateProblems(comment, now)];
  if (!comment.includes(RUNBOOK)) problems.push(`the band's comment does not point at ${RUNBOOK}`);
  const opened = /([\d,]+) agent PRs opened/.exec(comment);
  const merged = /([\d,]+) merged/.exec(comment);
  const hives = /([\d,]+) hives/.exec(comment);
  if (!opened) problems.push('the comment does not record the opened count ("N agent PRs opened")');
  if (!merged) problems.push('the comment does not record the merged count ("N merged")');
  if (!hives) problems.push('the comment does not record the hive count ("N hives")');
  const shownOpened = /^([\d,]+)\+$/.exec(stats["agent pull requests measured"] ?? "");
  if (!shownOpened) {
    problems.push(`"agent pull requests measured" must display a floor claim like "15,000+", found ${JSON.stringify(stats["agent pull requests measured"])}`);
  } else if (opened) {
    const recorded = parseCount(opened[1]);
    const shown = parseCount(shownOpened[1]);
    if (shown !== Math.floor(recorded / 500) * 500) {
      problems.push(`"agent pull requests measured" displays ${shownOpened[1]}+ but the comment records ${opened[1]}: display Math.floor(n / 500) * 500 with a "+" (never round up past the measurement)`);
    }
  }
  const shownMerged = /^(\d+)%$/.exec(stats["merged"] ?? "");
  if (!shownMerged) {
    problems.push(`"merged" must display a whole-percent claim like "86%", found ${JSON.stringify(stats["merged"])}`);
  } else if (opened && merged) {
    const pct = Math.round((100 * parseCount(merged[1])) / parseCount(opened[1]));
    if (Number(shownMerged[1]) !== pct) {
      problems.push(`"merged" displays ${shownMerged[1]}% but the comment records ${merged[1]} of ${opened[1]}: display Math.round(100 * merged / opened)`);
    }
  }
  const shownHives = /^(\d+)$/.exec(stats["hives reporting"] ?? "");
  if (!shownHives) {
    problems.push(`"hives reporting" must display a whole number, found ${JSON.stringify(stats["hives reporting"])}`);
  } else if (hives && Number(shownHives[1]) !== parseCount(hives[1])) {
    problems.push(`"hives reporting" displays ${shownHives[1]} but the comment records ${hives[1]}`);
  }
  return problems;
}

// --- parsing the homepage ----------------------------------------------------

// The two hand-copied bands, as { name, comment, stats, line } entries. The
// proof band is the <dl class="stats"> after the "Figures from Hive's own
// project" container (its comment lives inside the <dl>); the benchmarks
// teaser is the <dl class="stats benchmarks-stats"> with its comment just
// before it. A band whose container or comment cannot be found is simply
// absent from the result, which the live check reports by name.
export function homepageBands(html) {
  const out = [];
  const proofAt = html.indexOf('aria-label="Figures from Hive\'s own project"');
  if (proofAt >= 0) {
    const dl = /<dl class="stats">([\s\S]*?)<\/dl>/.exec(html.slice(proofAt));
    const comment = dl && /<!--([\s\S]*?)-->/.exec(dl[1]);
    if (dl && comment) {
      out.push({ name: "proof", comment: comment[1], stats: statsByLabel(dl[1]), line: lineOf(html, proofAt) });
    }
  }
  const benchDl = /<dl class="stats benchmarks-stats"[^>]*>([\s\S]*?)<\/dl>/.exec(html);
  if (benchDl) {
    // The measurement comment is the nearest one before the <dl>, not any
    // earlier comment the page carries: anchor on the band, then look back.
    const before = html.slice(0, benchDl.index);
    const open = before.lastIndexOf("<!--");
    const close = before.lastIndexOf("-->");
    // close > open: the nearest comment before the band both opened and
    // closed before it; otherwise the band's comment is missing or malformed.
    if (open >= 0 && close > open) {
      out.push({ name: "benchmarks", comment: before.slice(open + 4, close), stats: statsByLabel(benchDl[1]), line: lineOf(html, open) });
    }
  }
  return out;
}

// --- fixtures ----------------------------------------------------------------

const NOW = new Date("2026-12-22T12:00:00Z");
const daysAgo = (d) => new Date(NOW - d * DAY_MS);
const asOf = (d) => `As of ${d.toISOString().slice(0, 10)}`;

const PROOF_STATS = {
  "merged pull requests": "15,500+",
  "median issue close time": "2 hours",
  "counting since": "April 2026",
};
const PROOF_COMMENT = `${asOf(daysAgo(3))}. Merged PRs: gh api 'search/issues?q=repo:hivecommons/hive+is:pr+is:merged' -> 15,596.
     Median close time: median of closedAt - createdAt over every closed issue (9,107 issues) -> 2.00 hours.
     Refresh procedure and owner: ${RUNBOOK}; scripts/homepage-figures.test.mjs fails once this date passes a 42-day window.`;

const BENCH_STATS = {
  "agent pull requests measured": "15,000+",
  merged: "86%",
  "hives reporting": "25",
};
const BENCH_COMMENT = `${asOf(daysAgo(3))}, from /benchmarks/data/index.json (author-role cells,
     synthetic excluded): 15,151 agent PRs opened, 13,055 merged, 25 hives.
     Refresh procedure and owner: ${RUNBOOK}.`;

test("fixture: a fresh, self-consistent pair of bands passes", () => {
  assert.deepEqual(proofBandProblems({ comment: PROOF_COMMENT, stats: PROOF_STATS, now: NOW }), []);
  assert.deepEqual(benchmarksBandProblems({ comment: BENCH_COMMENT, stats: BENCH_STATS, now: NOW }), []);
});

test("fixture: the measurement date is required, real, not future, and within 42 days", () => {
  assert.match(dateProblems("no date here", NOW).join("\n"), /no "As of YYYY-MM-DD"/);
  assert.match(proofBandProblems({ comment: "As of 2026-02-31. Merged PRs: … -> 15,596.", stats: PROOF_STATS, now: NOW }).join("\n"), /not a real calendar date/);
  assert.match(proofBandProblems({ comment: `${asOf(daysAgo(-1))}. Merged PRs: … -> 15,596.`, stats: PROOF_STATS, now: NOW }).join("\n"), /in the future/);
  for (const [comment, label] of [
    [PROOF_COMMENT.replace(asOf(daysAgo(3)), asOf(daysAgo(43))), "proof, 43 days"],
    [BENCH_COMMENT.replace(asOf(daysAgo(3)), asOf(daysAgo(43))), "benchmarks, 43 days"],
  ]) {
    assert.match(proofBandProblems({ comment, stats: PROOF_STATS, now: NOW }).join("\n"), /days old \(limit 42\)/, label);
  }
  // A date-only "as of" is a fraction of a day older than its calendar
  // distance, so the effective deadline is 41 calendar days back: fresh
  // enough to pass here, one day older and the window above has failed.
  assert.deepEqual(proofBandProblems({ comment: PROOF_COMMENT.replace(asOf(daysAgo(3)), asOf(daysAgo(41))), stats: PROOF_STATS, now: NOW }), []);
});

test("fixture: a band whose comment lost the runbook pointer fails", () => {
  assert.match(proofBandProblems({ comment: PROOF_COMMENT.replace(RUNBOOK, "nowhere"), stats: PROOF_STATS, now: NOW }).join("\n"), new RegExp(`does not point at ${RUNBOOK.replace("/", "\\/")}`));
});

test("fixture: the displayed figures must match the recorded measurements", () => {
  // A comment refreshed without its <dd>: the recorded count moved, the display did not.
  const refreshed = PROOF_COMMENT.replace("15,596", "16,204").replace("-> 2.00 hours", "-> 2.61 hours");
  const staleDisplay = proofBandProblems({ comment: refreshed, stats: PROOF_STATS, now: NOW });
  assert.match(staleDisplay.join("\n"), /"merged pull requests" displays 15,500\+ but the comment records 16,204/);
  assert.match(staleDisplay.join("\n"), /"median issue close time" displays 2 hours but the comment records 2.61/);
  // Rounding up past the measurement is the oversell the gate exists to stop.
  const inflated = proofBandProblems({ comment: PROOF_COMMENT, stats: { ...PROOF_STATS, "merged pull requests": "15,600+" }, now: NOW });
  assert.match(inflated.join("\n"), /displays 15,600\+ but the comment records 15,596/);
  // Malformed displays are reported, not crashed on.
  for (const bad of ["15,596", "lots", ""]) {
    assert.match(proofBandProblems({ comment: PROOF_COMMENT, stats: { ...PROOF_STATS, "merged pull requests": bad }, now: NOW }).join("\n"), /must display a floor claim/, bad);
  }
  assert.match(proofBandProblems({ comment: PROOF_COMMENT, stats: { ...PROOF_STATS, "counting since": "Spring 2026" }, now: NOW }).join("\n"), /Month YYYY/);
  assert.match(proofBandProblems({ comment: PROOF_COMMENT, stats: { ...PROOF_STATS, "counting since": "December 2027" }, now: NOW }).join("\n"), /in the future/);
});

test("fixture: the benchmarks teaser must match its recorded cells", () => {
  const drift = benchmarksBandProblems({ comment: BENCH_COMMENT, stats: { ...BENCH_STATS, "agent pull requests measured": "9,500+" }, now: NOW });
  assert.match(drift.join("\n"), /"agent pull requests measured" displays 9,500\+ but the comment records 15,151/);
  const pct = benchmarksBandProblems({ comment: BENCH_COMMENT, stats: { ...BENCH_STATS, merged: "87%" }, now: NOW });
  assert.match(pct.join("\n"), /"merged" displays 87% but the comment records 13,055 of 15,151/);
  const hives = benchmarksBandProblems({ comment: BENCH_COMMENT, stats: { ...BENCH_STATS, "hives reporting": "29" }, now: NOW });
  assert.match(hives.join("\n"), /"hives reporting" displays 29 but the comment records 25/);
  // The floor is to 500, matching the band's own display convention: a
  // measurement still inside the same 500-block keeps the same display (and
  // a percentage that still rounds to 86).
  assert.deepEqual(benchmarksBandProblems({ comment: BENCH_COMMENT.replace("15,151", "15,199"), stats: BENCH_STATS, now: NOW }), []);
  for (const [missing, re] of [
    ["agent PRs opened", /does not record the opened count/],
    ["merged", /does not record the merged count/],
    ["hives", /does not record the hive count/],
  ]) {
    assert.match(benchmarksBandProblems({ comment: BENCH_COMMENT.replace(new RegExp(`[\\d,]+ ${missing}`), "nope"), stats: BENCH_STATS, now: NOW }).join("\n"), re, missing);
  }
});

test("fixture: a missing <dd> or a lost runbook pointer is reported by name, not crashed on", () => {
  const proof = proofBandProblems({ comment: PROOF_COMMENT, stats: {}, now: NOW }).join("\n");
  assert.match(proof, /"merged pull requests" must display a floor claim.*undefined/);
  assert.match(proof, /"median issue close time" must display a whole-hour claim/);
  assert.match(proof, /"counting since" must display a "Month YYYY"/);
  // A median that rounds differently from the recorded one is the same drift as the merged count.
  assert.match(proofBandProblems({ comment: PROOF_COMMENT.replace("-> 2.00 hours", "-> 3.40 hours"), stats: PROOF_STATS, now: NOW }).join("\n"), /displays 2 hours but the comment records 3.40/);
  const bench = benchmarksBandProblems({ comment: BENCH_COMMENT, stats: {}, now: NOW }).join("\n");
  assert.match(bench, /"agent pull requests measured" must display a floor claim/);
  assert.match(bench, /"merged" must display a whole-percent claim/);
  assert.match(bench, /"hives reporting" must display a whole number/);
  assert.match(benchmarksBandProblems({ comment: BENCH_COMMENT.replace(RUNBOOK, "nowhere"), stats: BENCH_STATS, now: NOW }).join("\n"), new RegExp(`does not point at ${RUNBOOK.replace("/", "\\/")}`));
});

// --- live check --------------------------------------------------------------

test("the homepage's two stats bands are found, fresh and consistent with their recorded measurements", () => {
  const bands = homepageBands(HOMEPAGE);
  const names = bands.map((b) => b.name).sort();
  assert.deepEqual(names, ["benchmarks", "proof"], "index.html must carry exactly the proof and benchmarks stats bands this gate reads");
  const now = new Date();
  for (const band of bands) {
    const problems = band.name === "proof"
      ? proofBandProblems({ comment: band.comment, stats: band.stats, now })
      : benchmarksBandProblems({ comment: band.comment, stats: band.stats, now });
    for (const p of problems) assert.fail(`index.html:${band.line} (${band.name} band): ${p}`);
  }
});

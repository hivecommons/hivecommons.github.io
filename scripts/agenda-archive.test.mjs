#!/usr/bin/env node
// Static gate over the meeting-record archive (the /agenda pages). The archive
// is the community's canonical meeting record (#514): one dated directory per
// held meeting under agenda/ plus one dated skip entry per deliberately
// skipped biweekly slot (#615), all listed on agenda/index.html, with the
// Google Doc kept as the live-editing surface. Nothing else notices when a
// meeting is archived without its index entry (a page no visitor can reach),
// when an index entry points at a page that was never committed or was
// renamed (a dead archive link on a canonical page), when a new page drifts
// off the YYYY-MM-DD permalink scheme the runbook documents, or when the
// live-doc link — the only path from the archive back to the editing
// surface — is dropped from the index while the doc remains the working
// surface. Nothing else notices either when a skip entry loses its skipped
// date, its "no meeting" wording or its data-resumes date, when a skip claims
// meetings resume on or before the skipped slot or on a slot that is itself
// skipped, when one slot is recorded as both held and skipped, or when the
// interleaved list stops being one newest-first chronology. Each rule has a
// fixture self-test. Zero dependencies.
// Usage: node --test scripts/agenda-archive.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const AGENDA_DIR = join(ROOT, "agenda");
const INDEX = join(AGENDA_DIR, "index.html");

// The Google Doc that stays the live-editing surface for the next meeting's
// agenda. It was /agenda's redirect target before the archive existed; if the
// doc is ever replaced, update this pin together with the link on the index.
export const LIVE_DOC_URL =
  "https://docs.google.com/document/d/1eVJnPR4zua5ZhOqg-vVT-ndBpwXbPOdXar7AZqlqky0/edit?usp=sharing";

// hrefs on a page, HTML entities decoded.
export function hrefs(html) {
  return [...html.matchAll(/<a\b[^>]*\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
    .map((m) => (m[1] ?? m[2]).replace(/&amp;/g, "&"));
}

// The dated notes pages committed under agenda/, e.g. ["2026-12-03"] — one
// directory per meeting, index.html inside.
export function notesPages(dir = AGENDA_DIR, fs = { readdirSync, statSync }) {
  return fs
    .readdirSync(dir)
    .filter((n) => {
      const full = join(dir, n);
      return n !== "index.html" && !n.includes(".") && fs.statSync(full).isDirectory();
    })
    .sort();
}

export function isDatedName(name) {
  return /^\d{4}-\d{2}-\d{2}$/.test(name);
}

// Problems for one page's set of archive links (as "/agenda/<date>/" paths)
// against the committed notes pages.
export function archiveProblems(links, pages) {
  const problems = [];
  const listed = new Set(links);
  for (const p of pages) {
    if (!isDatedName(p)) problems.push(`agenda/${p}/ does not follow the YYYY-MM-DD permalink scheme`);
    if (!listed.has(`/agenda/${p}/`)) problems.push(`agenda/${p}/ is committed but not listed on agenda/index.html`);
  }
  for (const l of links) {
    if (!pages.includes(l.replace(/^\/agenda\/|\/$/g, ""))) {
      problems.push(`agenda/index.html links ${l}, which is not a committed notes page`);
    }
  }
  return problems;
}

// --- fixture self-tests ------------------------------------------------------

test("fixture: hrefs reads double- and single-quoted values and decodes entities", () => {
  assert.deepEqual(hrefs('<a href="/agenda/2026-12-03/">a</a><a href=\'/agenda/x/\'><span>b</span></a>'), [
    "/agenda/2026-12-03/",
    "/agenda/x/",
  ]);
  assert.deepEqual(hrefs('<a href="https://x.test/a?b=1&amp;c=2">d</a>'), ["https://x.test/a?b=1&c=2"]);
  assert.deepEqual(hrefs("<p>no links</p>"), []);
});

test("fixture: a consistent archive passes with dated permalinks", () => {
  assert.deepEqual(
    archiveProblems(["/agenda/2026-12-03/", "/agenda/2026-11-19/"], ["2026-11-19", "2026-12-03"]),
    [],
  );
});

test("fixture: an unlisted page, a dead index entry and an off-scheme name are reported", () => {
  assert.deepEqual(
    archiveProblems(["/agenda/2026-12-03/"], ["2026-12-03", "2026-11-19"]),
    ["agenda/2026-11-19/ is committed but not listed on agenda/index.html"],
  );
  assert.deepEqual(
    archiveProblems(["/agenda/2026-12-03/", "/agenda/2026-11-19/"], ["2026-12-03"]),
    ["agenda/index.html links /agenda/2026-11-19/, which is not a committed notes page"],
  );
  assert.deepEqual(
    archiveProblems(["/agenda/dec-3/"], ["dec-3"]),
    ["agenda/dec-3/ does not follow the YYYY-MM-DD permalink scheme"],
  );
  assert.deepEqual(
    archiveProblems([], ["dec-3"]),
    [
      "agenda/dec-3/ does not follow the YYYY-MM-DD permalink scheme",
      "agenda/dec-3/ is committed but not listed on agenda/index.html",
    ],
  );
});

test("fixture: the index page itself is never a notes page, and loose files are not either", () => {
  const dirs = new Set(["2026-12-03", "index.html", "2026-12-03.html"]);
  const fs = {
    readdirSync: () => [...dirs],
    statSync: (p) => ({ isDirectory: () => !p.endsWith(".html") }),
  };
  assert.deepEqual(notesPages(AGENDA_DIR, fs), ["2026-12-03"]);
});

// Meeting notes are transcribed from a shared document and can carry a
// person's email address. The site publishes names, never personal addresses:
// the only addresses allowed on a notes page are the project's own
// (@hivecommons.dev, the footer's security contact).
export function personalEmails(html) {
  const found = html.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) || [];
  return found.filter((a) => !a.toLowerCase().endsWith("@hivecommons.dev"));
}

test("fixture: personalEmails reports addresses outside hivecommons.dev only", () => {
  assert.deepEqual(personalEmails("<p>Security contact: security@hivecommons.dev.</p>"), []);
  assert.deepEqual(personalEmails("<li>topic (jane.doe@us.example.com)</li>"), ["jane.doe@us.example.com"]);
  assert.deepEqual(personalEmails("<p>no address here</p>"), []);
});

// --- skipped meetings (#615) --------------------------------------------------
//
// The archive is also the record of biweekly slots that deliberately did not
// meet (a holiday break, an off week): a skipped slot gets a dated entry in
// the same list, marked class="meeting-skip", carrying the skipped date as
// <time datetime="YYYY-MM-DD"> and the next held meeting after the skip as
// data-resumes="YYYY-MM-DD". Without the entry a planned break is
// indistinguishable from a community that stopped meeting; without the
// structured shape, skips rot into ad-hoc prose no gate checks.

// The <li> entries of the archive list: the items inside the section the
// archive heading labels, so the prose lists elsewhere on the page are never
// mistaken for archive entries.
export function archiveListItems(html) {
  const section = html.match(/<section\b[^>]*aria-labelledby="archive-title"[^>]*>([\s\S]*?)<\/section>/);
  return section ? [...section[1].matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)].map((m) => m[0]) : [];
}

const SKIP_CLASS = /class\s*=\s*["'][^"']*\bmeeting-skip\b/;

// The date an archive entry is anchored at: the <time datetime> a skip entry
// carries (the skipped date comes first in the markup), the /agenda/<date>/
// link a held entry carries, or null when the entry is dated neither way.
export function entryDate(item) {
  if (SKIP_CLASS.test(item)) {
    const t = item.match(/<time\b[^>]*\bdatetime\s*=\s*["'](\d{4}-\d{2}-\d{2})["']/);
    return t ? t[1] : null;
  }
  const held = item.match(/href\s*=\s*["']\/agenda\/(\d{4}-\d{2}-\d{2})\/["']/);
  return held ? held[1] : null;
}

// Problems in the archive's skip entries: a skip that lost its date, its
// "no meeting" wording or its data-resumes date, resumes on or before the
// skipped meeting or on a slot that is itself skipped, or collides with a
// held meeting (a slot is one or the other, never both).
export function skipProblems(items, pages) {
  const problems = [];
  const held = new Set(pages);
  const skipped = new Set(items.filter((i) => SKIP_CLASS.test(i)).map(entryDate));
  for (const item of items) {
    if (!SKIP_CLASS.test(item)) continue;
    const date = entryDate(item);
    const label = date ? `the skip entry for ${date}` : "an undated meeting-skip entry";
    const resumes = item.match(/data-resumes\s*=\s*["'](\d{4}-\d{2}-\d{2})["']/);
    if (!date) {
      problems.push('a meeting-skip entry on agenda/index.html carries no <time datetime="YYYY-MM-DD"> date');
    } else {
      if (held.has(date)) problems.push(`agenda/${date}/ is recorded as both a held meeting and a skipped one`);
      if (!/no meeting/i.test(item)) problems.push(`${label} does not say the meeting was not held`);
    }
    if (!resumes) {
      problems.push(`${label} carries no data-resumes date — a skip must say when meetings resume`);
    } else {
      if (date && resumes[1] <= date) {
        problems.push(`${label} resumes on ${resumes[1]}, which is not after the skipped meeting`);
      }
      if (skipped.has(resumes[1])) {
        problems.push(`${label} resumes on ${resumes[1]}, which is itself recorded as skipped`);
      }
    }
  }
  return problems;
}

// The archive list is one chronology, newest first: held meetings and skipped
// slots interleaved, every entry dated, no date twice.
export function chronologyProblems(items) {
  const problems = [];
  let prev = null;
  for (const item of items) {
    const date = entryDate(item);
    if (!date) {
      problems.push(`an archive entry on agenda/index.html carries no date: ${item.replace(/<[^>]*>/g, "").trim().slice(0, 60)}`);
      continue;
    }
    if (prev && date >= prev) problems.push(`the archive entry for ${date} is not newest-first (it follows ${prev})`);
    prev = date;
  }
  return problems;
}

// --- fixture self-tests ------------------------------------------------------

test("fixture: archiveListItems reads only the archive section's entries", () => {
  const html =
    '<section aria-labelledby="archive-title"><ul class="meeting-notes">' +
    '<li><a href="/agenda/2026-12-03/">December 3, 2026</a> — held.</li>' +
    '<li class="meeting-skip" data-resumes="2027-01-14"><time datetime="2026-12-17">December 17, 2026</time> — no meeting: holiday break.</li>' +
    "</ul></section>" +
    '<section aria-labelledby="how-title"><ul class="meeting-notes"><li>prose, not an archive entry</li></ul></section>';
  assert.equal(archiveListItems(html).length, 2);
  assert.deepEqual(archiveListItems("<main><p>no archive section</p></main>"), []);
});

test("fixture: a structured skip passes, and one that lost its structure is reported", () => {
  const skip = (d) =>
    `<li class="meeting-skip" data-resumes="2027-01-14"><time datetime="${d}">${d}</time> — no meeting: holiday break.</li>`;
  assert.deepEqual(skipProblems([skip("2026-12-31")], ["2026-12-03"]), []);
  assert.deepEqual(
    skipProblems(['<li class="meeting-skip"><time datetime="2026-12-31">December 31, 2026</time> — no meeting: holiday break.</li>'], []),
    ["the skip entry for 2026-12-31 carries no data-resumes date — a skip must say when meetings resume"],
  );
  assert.deepEqual(
    skipProblems(['<li class="meeting-skip" data-resumes="2026-12-01"><time datetime="2026-12-31">x</time> — no meeting.</li>'], []),
    ["the skip entry for 2026-12-31 resumes on 2026-12-01, which is not after the skipped meeting"],
  );
  assert.deepEqual(
    skipProblems(['<li class="meeting-skip" data-resumes="2027-01-14"><time datetime="2026-12-31">x</time> — holiday break.</li>'], []),
    ["the skip entry for 2026-12-31 does not say the meeting was not held"],
  );
  assert.deepEqual(
    skipProblems([skip("2026-12-03")], ["2026-12-03"]),
    ["agenda/2026-12-03/ is recorded as both a held meeting and a skipped one"],
  );
  assert.deepEqual(
    skipProblems(
      [
        '<li class="meeting-skip" data-resumes="2026-12-31"><time datetime="2026-12-17">x</time> — no meeting.</li>',
        skip("2026-12-31"),
      ],
      [],
    ),
    ["the skip entry for 2026-12-17 resumes on 2026-12-31, which is itself recorded as skipped"],
  );
  assert.deepEqual(
    skipProblems(['<li class="meeting-skip">holiday break</li>'], []),
    [
      'a meeting-skip entry on agenda/index.html carries no <time datetime="YYYY-MM-DD"> date',
      "an undated meeting-skip entry carries no data-resumes date — a skip must say when meetings resume",
    ],
  );
});

test("fixture: the chronology interleaves held meetings and skipped slots, newest first", () => {
  const held = '<li><a href="/agenda/2026-12-03/">December 3, 2026</a> — held.</li>';
  const skip = (d) =>
    `<li class="meeting-skip" data-resumes="2027-01-14"><time datetime="${d}">${d}</time> — no meeting: holiday break.</li>`;
  assert.deepEqual(chronologyProblems([skip("2026-12-31"), skip("2026-12-17"), held]), []);
  assert.deepEqual(
    chronologyProblems([held, skip("2026-12-17")]),
    ["the archive entry for 2026-12-17 is not newest-first (it follows 2026-12-03)"],
  );
  assert.deepEqual(
    chronologyProblems([held, '<li><a href="/agenda/2026-12-03/">again</a></li>']),
    ["the archive entry for 2026-12-03 is not newest-first (it follows 2026-12-03)"],
  );
  assert.deepEqual(
    chronologyProblems(['<li>an undated aside</li>']),
    ["an archive entry on agenda/index.html carries no date: an undated aside"],
  );
});

// --- live checks -------------------------------------------------------------

const indexHtml = readFileSync(INDEX, "utf8");

test("the agenda archive index and dated notes pages exist", () => {
  assert.ok(indexHtml.includes("<main"), "agenda/index.html is not a content page");
  const pages = notesPages();
  assert.ok(pages.length > 0, "no dated meeting-notes directories under agenda/");
  assert.ok(pages.every(isDatedName), `off-scheme notes page: ${pages.filter((p) => !isDatedName(p)).join(", ")}`);
  for (const p of pages) {
    assert.ok(
      statSync(join(AGENDA_DIR, p, "index.html")).isFile(),
      `agenda/${p}/ has no index.html`,
    );
  }
});

test("every notes page is listed on the index and every index entry is a committed page", () => {
  const links = hrefs(indexHtml).filter((h) => h.startsWith("/agenda/") && h !== "/agenda/");
  assert.ok(links.length > 0, "agenda/index.html links no dated notes page");
  assert.deepEqual(archiveProblems(links, notesPages()), []);
});

test("skipped meetings are recorded as dated entries that say when meetings resume", () => {
  const items = archiveListItems(indexHtml);
  assert.ok(items.length > 0, "agenda/index.html lists no archive entry");
  assert.deepEqual(skipProblems(items, notesPages()), []);
});

test("the archive list stays one newest-first chronology of held and skipped meetings", () => {
  assert.deepEqual(chronologyProblems(archiveListItems(indexHtml)), []);
});

test("agenda/index.html links the live Google Doc editing surface", () => {
  assert.ok(
    hrefs(indexHtml).includes(LIVE_DOC_URL),
    `agenda/index.html no longer links the live agenda doc (${LIVE_DOC_URL}) — if the doc moved, update the link and this pin together`,
  );
});

test("every dated notes page links back to the archive index and the site stylesheet", () => {
  for (const name of notesPages()) {
    const html = readFileSync(join(AGENDA_DIR, name, "index.html"), "utf8");
    assert.ok(hrefs(html).includes("/agenda/"), `agenda/${name}/index.html does not link back to /agenda/`);
    assert.ok(
      /<link\s+rel="stylesheet"\s+href="\/style\.css">/.test(html),
      `agenda/${name}/index.html does not link /style.css`,
    );
  }
});

test("no dated notes page publishes a personal email address", () => {
  for (const name of notesPages()) {
    const html = readFileSync(join(AGENDA_DIR, name, "index.html"), "utf8");
    const count = personalEmails(html).length;
    assert.equal(
      count,
      0,
      `agenda/${name}/index.html publishes ${count} email address(es) outside hivecommons.dev: remove them, the notes name people and never give an address`,
    );
  }
});

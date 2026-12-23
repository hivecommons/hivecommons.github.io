#!/usr/bin/env node
// Adopters-drift gate for the homepage's social proof (#499). The adopters
// band, the "run Hive in production" note under it and llms.txt's matching
// sentence are hand-copied from hive's ADOPTERS.md — the file the site itself
// names as the list — and that source is designed to change without this
// repository hearing about it: adopters are invited to open PRs against it
// directly. llms-txt.test.mjs only keeps the copies equal to each other
// (internal parity), so an adopter added, renamed or moved to Production in
// ADOPTERS.md leaves the site's strongest evaluation claim silently stale.
// This tool fetches ADOPTERS.md, reads its adopter table (the documented
// `| Organization | Description | Maturity Level | Further Information |`
// schema) and reports drift both ways: the band's names vs the table's
// organizations, and the production set the note and llms.txt claim vs the
// table's currently-Production tier (a tier kept with its dated "(until …)"
// qualifier still counts as listed but no longer runs Hive in production).
// PRs and pushes run it with --warn (an out-of-band
// adopter PR must not block contributors, the check-links.sh --external-warn
// split); the weekly scheduled run and manual dispatch hard-fail, so drift
// flows into the weekly-alert tracking issue like link rot. Zero dependencies.
// Usage: node scripts/check-adopters.mjs [--warn]
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

// The copy of ADOPTERS.md the site's own note links to; `HEAD` follows hive's
// default branch, so a branch rename cannot silently strand the check.
export const ADOPTERS_URL = "https://raw.githubusercontent.com/hivecommons/hive/HEAD/ADOPTERS.md";

// The maturity levels ADOPTERS.md's "Adopter Tiers" section allows. A row
// carrying anything else is reported rather than guessed at. A row whose
// deployment has since ended or moved off Hive keeps its tier with a dated
// qualifier — "Production (until 2026-12-17)" — which that section documents;
// such a row is still listed (the band may keep it) but no longer runs Hive
// in production (the note and llms.txt must not claim it).
export const TIERS = ["Production", "Pre-production", "Evaluation"];

// `Production` / `PRE-PRODUCTION` / `Evaluation (until 2026-12-17)` etc.: a
// documented tier, optionally kept with the dated qualifier that marks the
// deployment as ended. Group 1 is the tier, group 2 the date it stopped
// holding.
const MATURITY = /^\s*(Production|Pre-production|Evaluation)\s*(?:\(\s*until\s+(.+?)\s*\))?\s*$/i;

// "A, B, C and D." / "A, B, C, and D." / "A and B." / "A." -> ["A","B","C","D"]
// A trailing sentence period is dropped; a period inside a name
// ("tunaos.org") survives.
export function splitProseList(text) {
  return (text ?? "")
    .replace(/\s+/g, " ")
    .replace(/[\s.;]+$/, "")
    .split(/,\s*(?:and\s+)?|\s+and\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// A table cell's visible text: `[Name](url)` -> `Name`, plain text unchanged.
export function markdownCellName(cell) {
  const m = /^\s*\[([^\]]+)\]\([^)]*\)\s*$/.exec(cell);
  return (m ? m[1] : cell).replace(/\s+/g, " ").trim();
}

// The adopters table of ADOPTERS.md as { adopters: [{ name, maturity, until? }],
// problems: [] }: the first table whose header row matches the documented
// schema (Organization / Description / Maturity Level / Further Information)
// followed by a `| --- |` separator. `until` is set only for a tier kept with
// its dated qualifier, marking a deployment that has ended. A missing table,
// a row that lost the 4-column shape or a row with an unknown maturity is a
// problem, not a crash — the weekly run must say what it could not read.
export function parseAdoptersTable(markdown) {
  const out = { adopters: [], problems: [] };
  const lines = (markdown ?? "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const header = splitTableRow(lines[i]);
    if (!header || header[0] !== "Organization" || header[2] !== "Maturity Level") continue;
    if (!isSeparatorRow(lines[i + 1])) continue;
    for (let j = i + 2; j < lines.length; j++) {
      if (!/^\s*\|/.test(lines[j])) break;
      const cells = splitTableRow(lines[j]);
      if (!cells) {
        out.problems.push(`ADOPTERS.md's adopters table has a row that is not the documented 4-column shape: "${lines[j].trim()}"; teach scripts/check-adopters.mjs the new shape`);
        continue;
      }
      const name = markdownCellName(cells[0]);
      const maturity = cells[2].replace(/\s+/g, " ").trim();
      if (!name && !maturity) continue;
      const m = MATURITY.exec(maturity);
      if (!m) {
        out.problems.push(`ADOPTERS.md lists "${name}" with maturity "${maturity}", which is not one of the documented tiers (${TIERS.join(", ")}, each optionally kept with a dated "(until …)" qualifier); teach scripts/check-adopters.mjs what it means`);
        continue;
      }
      const tier = TIERS.find((t) => t.toLowerCase() === m[1].toLowerCase());
      out.adopters.push(m[2] ? { name, maturity: tier, until: m[2] } : { name, maturity: tier });
    }
    return out;
  }
  out.problems.push("ADOPTERS.md no longer carries the adopters table (the `| Organization | Description | Maturity Level | Further Information |` schema under a `| --- |` separator); teach scripts/check-adopters.mjs the new shape");
  return out;
}

// `| a | b | c | d |` -> ["a","b","c","d"]; null when the line is not a
// 4-column table row.
function splitTableRow(line) {
  const m = /^\s*\|(.*)\|\s*$/.exec(line);
  if (!m) return null;
  const cells = m[1].split("|").map((c) => c.trim());
  return cells.length >= 4 ? cells : null;
}

// The `| --- | --- |` line under a table header.
function isSeparatorRow(line) {
  return /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(line ?? "");
}

// The adopters band's names from index.html: the visible label of each logo
// (the first <span> of each <ul class="logo-strip"> entry, screen-reader-only
// spans stripped so "Project Bluefin<span class="sr-only">: watch the
// talk</span>" reads as "Project Bluefin").
export function bandAdopters(html) {
  const strip = html.indexOf('<ul class="logo-strip">');
  if (strip < 0) return null;
  const end = html.indexOf("</ul>", strip);
  if (end < 0) return null;
  const names = [];
  for (const li of html.slice(strip, end).matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)) {
    const label = li[1]
      .replace(/<span class="sr-only">[\s\S]*?<\/span>/g, "")
      .match(/<span>([\s\S]*?)<\/span>/);
    if (label) names.push(decode(label[1]));
  }
  return names;
}

// The production names from the adopters note: "A, B, and C run Hive in
// production." -> ["A","B","C"]; null when the note (or its sentence) is gone.
export function noteProductionAdopters(html) {
  const m = html.match(/<p class="adopters-note">([^<]+?) run Hive in production\./);
  return m ? splitProseList(decode(m[1])) : null;
}

// The production names from llms.txt's adopters sentence: "Hive runs in
// production at A, B and Z;" -> ["A","B","Z"]; null when the sentence is gone.
// Only a period or semicolon followed by whitespace or the end of the input
// ends the sentence, so a period inside an adopter's name ("tunaos.org")
// survives instead of truncating the list (#537 review).
export function llmsProductionAdopters(text) {
  const m = (text ?? "").match(/Hive runs in production at ((?:[^.;\n]|\.(?=\S))+?)[.;](?=\s|$)/);
  return m ? splitProseList(m[1]) : null;
}

function decode(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

// Drift between the site's copies and the parsed table. `band` is the logo
// strip's names, `noteProduction` and `llmsProduction` the production sets the
// note and llms.txt claim (null when the sentence is gone), `table` what
// parseAdoptersTable read. Each argument may be undefined to narrow the check.
// A tier kept with its dated "(until …)" qualifier still counts as listed (the
// band may keep the logo) but not as running Hive in production (the note and
// llms.txt must not name it).
export function adoptersProblems({ band, noteProduction, llmsProduction, table }) {
  const problems = [...table.problems];
  const byName = new Map(table.adopters.map((a) => [a.name, a]));
  if (band !== undefined) {
    if (band === null) {
      problems.push("index.html lost its adopters band (<ul class=\"logo-strip\">); restore it or update this gate");
    } else {
      for (const a of table.adopters) {
        if (!band.includes(a.name)) problems.push(`index.html's adopters band omits ${a.name} (ADOPTERS.md lists it as ${maturityLabel(a)})`);
      }
      for (const name of band) {
        if (!byName.has(name)) problems.push(`index.html's adopters band lists ${name}, which ADOPTERS.md no longer lists`);
      }
    }
  }
  if (noteProduction !== undefined) {
    if (noteProduction === null) {
      problems.push("index.html's adopters note no longer names its production adopters in a \"… run Hive in production.\" sentence; restore it or update this gate");
    } else {
      problems.push(...productionSetProblems(noteProduction, byName, "the index.html adopters note"));
    }
  }
  if (llmsProduction !== undefined) {
    if (llmsProduction === null) {
      problems.push("llms.txt no longer names the production adopters in a \"Hive runs in production at …\" sentence; restore it or update this gate");
    } else {
      problems.push(...productionSetProblems(llmsProduction, byName, "llms.txt's adopters sentence"));
    }
  }
  return problems;
}

function productionSetProblems(claimed, byName, where) {
  const problems = [];
  for (const name of claimed) {
    const a = byName.get(name);
    if (!a) continue; // the band diff already reported it
    if (a.maturity !== "Production" || a.until) {
      problems.push(`${name} is named as running Hive in production in ${where} but ADOPTERS.md lists it as ${maturityLabel(a)}`);
    }
  }
  for (const a of byName.values()) {
    if (a.maturity === "Production" && !a.until && !claimed.includes(a.name)) {
      problems.push(`${a.name} runs Hive in production per ADOPTERS.md but ${where} does not name it`);
    }
  }
  return problems;
}

// "Production" / "Production (until 2026-12-17)" for messages and the summary.
function maturityLabel(a) {
  return a.until ? `${a.maturity} (until ${a.until})` : a.maturity;
}

// The `links` job must keep running this gate with the warn-vs-fail split:
// the #499 blind spot was exactly a claim no check compared to its source,
// and nothing else notices a dropped step or a flag that stopped being
// conditional on the scheduled runs.
export function wiringProblems(yaml) {
  const job = /^\s{2}links:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return ["links.yml has no links job to carry the check-adopters step"];
  const problems = [];
  const run = /run:[^\n]*node scripts\/check-adopters\.mjs[^\n]*/.exec(job[1]);
  if (!run) {
    problems.push("the links job does not run scripts/check-adopters.mjs: the adopters band can silently drift from hive's ADOPTERS.md (#499)");
    return problems;
  }
  if (!/'--warn'/.test(run[0]) || !/schedule|workflow_dispatch/.test(run[0]) || !/--warn'?\s*\|\|\s*(?:''|"")/.test(run[0])) {
    problems.push("the check-adopters step does not pass --warn only outside schedule/workflow_dispatch, so either PRs hard-fail on out-of-band adopter changes or scheduled runs only warn");
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2).filter(Boolean);
  const unknown = args.filter((a) => a !== "--warn");
  if (unknown.length) {
    console.error(`::error::unexpected argument(s): ${unknown.join(" ")} (only --warn is accepted)`);
    process.exit(2);
  }
  const warn = args.includes("--warn");
  const url = process.env.ADOPTERS_URL || ADOPTERS_URL;
  let markdown = null;
  let fetchProblem = null;
  try {
    const res = await fetch(url, { headers: { "user-agent": "hivecommons-adopters-check/1.0 (+https://hivecommons.dev)" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    markdown = await res.text();
  } catch (e) {
    fetchProblem = `could not fetch ${url} (${e?.message ?? e})`;
  }
  const indexHtml = readFileSync(join(ROOT, "index.html"), "utf8");
  const problems = [];
  if (fetchProblem) {
    problems.push(fetchProblem);
  } else {
    const table = parseAdoptersTable(markdown);
    problems.push(...adoptersProblems({
      band: bandAdopters(indexHtml),
      noteProduction: noteProductionAdopters(indexHtml),
      llmsProduction: llmsProductionAdopters(readFileSync(join(ROOT, "llms.txt"), "utf8")),
      table,
    }));
    const production = table.adopters.filter((a) => a.maturity === "Production" && !a.until).map((a) => a.name);
    console.log(`adopters: ${table.adopters.length} in ADOPTERS.md (${production.length} production: ${production.join(", ") || "none"})`);
  }
  for (const p of problems) console.log(`${warn ? "::warning::" : "::error::"}${p}`);
  if (problems.length) {
    if (warn) {
      console.log("drift detected; warning only (--warn) — the weekly scheduled run fails on it");
    } else {
      process.exit(1);
    }
  }
}

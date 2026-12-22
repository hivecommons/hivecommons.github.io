#!/usr/bin/env node
// Release-currency gate for the homepage's hand-maintained "latest release"
// version pins (#495 — the durable fix #376 deferred until the drift recurred
// a third time). The project cards on index.html and the matching llms.txt
// bullets pin the latest release of the projects that show one (currently
// Crux and buzzsaw) as a freshness signal (the tag-new badge) and for LLM
// crawlers, and those pins are hand-bumped: the only gate covering them
// (scripts/llms-txt.test.mjs) keeps the two surfaces equal to each other,
// never equal to the project's actual latest release, so the site has
// advertised a stale version three times (#334, #376, #495 — crux v0.5.0
// shipped 2026-12-15 while both surfaces still said v0.4.0). This tool reads
// the pins off the committed tree (so a newly pinned card is covered the
// moment it is committed, without editing this file) and asks the releases
// API what each pinned project's latest release actually is. Drift warns on
// PR/push runs (--warn, the same split scripts/check-links.sh gives broken
// external links, #403/#404: a release landing while a PR is open must not
// block an unrelated contributor) and fails the weekly scheduled run and
// manual dispatch, so it reaches weekly-alert's tracking issue like link rot.
// Zero dependencies; needs `gh` with a token that can read public repos.
// Usage: node scripts/release-currency.mjs [--warn]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION_RE = /^v\d+\.\d+\.\d+$/;

// "https://github.com/hivecommons/crux" (a trailing path is dropped) ->
// "hivecommons/crux"; null for any other URL, so a card or bullet pointing
// elsewhere never produces a repo to query.
export function repoFromUrl(url) {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/.exec(url);
  return m ? `${m[1]}/${m[2]}` : null;
}

// The version pins on the index.html project cards: every carousel slide in
// the #projects section whose <h3> tag badge is a vX.Y.Z version and whose
// card links to a GitHub repository, as { name, repo, version }. A card whose
// badge is a word ("flagship", "prototype", "Spek for short", "Linux") makes
// no release claim and is skipped. Without a #projects section (or without
// its enclosing <section>...</section>) the whole document is scanned, so the
// gate keeps finding pins after a markup move instead of passing vacuously.
export function cardPins(html) {
  const h = html.indexOf('id="projects"');
  let scope = html;
  if (h >= 0) {
    const start = html.lastIndexOf("<section", h);
    const end = html.indexOf("</section>", h);
    if (start >= 0 && end >= 0) scope = html.slice(start, end);
  }
  const pins = [];
  for (const li of scope.matchAll(/<li class="slide" data-slide>([\s\S]*?)<\/li>/g)) {
    const h3 = li[1].match(/<h3>([\s\S]*?)<\/h3>/);
    if (!h3) continue;
    const tag = h3[1].match(/<span\b[^>]*>([^<]*)<\/span>/);
    if (!tag || !VERSION_RE.test(tag[1].trim())) continue;
    const repo = [...li[1].matchAll(/href="([^"]+)"/g)].map((m) => repoFromUrl(m[1])).find(Boolean);
    if (!repo) continue;
    pins.push({ name: h3[1].replace(/<span\b[\s\S]*?<\/span>/g, "").trim(), repo, version: tag[1].trim() });
  }
  return pins;
}

// The release claims in llms.txt: every "- [Name](url): ... Latest release
// vX.Y.Z ..." bullet as { name, repo, version }. The bullet's link is where
// the repo comes from; a bullet without the phrase (or pointing off GitHub)
// makes no claim this gate can check.
export function llmsClaims(text) {
  const claims = [];
  for (const b of text.matchAll(/^- \[([^\]]+)\]\(([^)]+)\):([^\n]*)$/gm)) {
    const v = b[3].match(/Latest release (v\d+\.\d+\.\d+)/);
    if (!v) continue;
    const repo = repoFromUrl(b[2]);
    if (!repo) continue;
    claims.push({ name: b[1].replace(/\s*\([^)]*\)\s*$/, "").trim(), repo, version: v[1] });
  }
  return claims;
}

// Problems for the pins and claims against the releases API's answers.
// `latest` maps repo to the `GET /repos/<repo>/releases/latest` answer
// ({ tag_name }) or to null when the repo has no latest release on record
// (the API 404s for a repository with no published release, or the call
// failed) — a pin a release cannot be read for is reported, not skipped.
export function currencyProblems({ pins, claims, latest }) {
  if (!pins.length && !claims.length) {
    return ["no version pins found on the index.html project cards or in llms.txt — this gate has nothing to check; if the pin markup changed, teach scripts/release-currency.mjs its new shape"];
  }
  const problems = [];
  for (const [surface, entries] of [["index.html card", pins], ["llms.txt", claims]]) {
    for (const e of entries) {
      const rel = latest[e.repo];
      if (!rel) {
        problems.push(`the ${surface} for ${e.name} pins ${e.version} but no latest release of ${e.repo} could be read: the repository has none on record, or the API call failed`);
        continue;
      }
      if (rel.tag_name !== e.version) {
        problems.push(`the ${surface} for ${e.name} pins ${e.version} but ${e.repo}'s latest release is ${rel.tag_name} — bump the pin on both surfaces, or drop the version claim`);
      }
    }
  }
  return problems;
}

// The `links` job must keep running this gate with the warn/fail split and the
// token its gh calls need: the #495 blind spot was pins no check covered, and
// nothing else notices a dropped step, flag or token.
export function wiringProblems(yaml) {
  const job = /^\s{2}links:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return ["links.yml has no links job to carry the release-currency step"];
  const problems = [];
  const run = /run:[^\n]*scripts\/release-currency\.mjs[^\n]*/.exec(job[1])?.[0];
  if (!run) {
    problems.push("the links job does not run scripts/release-currency.mjs: hand-maintained release pins drift silently (#495)");
  } else {
    if (!/schedule|workflow_dispatch/.test(run)) problems.push("the release-currency step does not pass --warn conditionally on schedule/workflow_dispatch (the #403/#404 warn-vs-fail split)");
    if (!/&&\s*'--warn'\s*\|\|\s*(?:''|"")/.test(run)) problems.push("the release-currency step must pass --warn only outside schedule/dispatch runs (`&& '--warn' || ''`), so the weekly run fails on drift");
  }
  if (!/GH_TOKEN:\s*\$\{\{ github\.token \}\}/.test(job[1])) {
    problems.push("the release-currency step does not pass GH_TOKEN: ${{ github.token }}, so its gh calls cannot authenticate");
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const warn = process.argv.includes("--warn");
  const pins = cardPins(readFileSync(join(root, "index.html"), "utf8"));
  const claims = llmsClaims(readFileSync(join(root, "llms.txt"), "utf8"));
  const latest = {};
  for (const repo of new Set([...pins, ...claims].map((e) => e.repo))) {
    try {
      latest[repo] = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/releases/latest`], { encoding: "utf8" }));
    } catch {
      latest[repo] = null;
    }
  }
  const problems = currencyProblems({ pins, claims, latest });
  for (const [surface, entries] of [["card", pins], ["llms.txt bullet", claims]]) {
    for (const e of entries) {
      console.log(`${e.repo}: ${e.name} ${surface} pins ${e.version}; latest release on record ${latest[e.repo]?.tag_name ?? "unreadable"}`);
    }
  }
  for (const p of problems) console.log(`${warn ? "::warning::" : "::error::"}${p}`);
  process.exit(problems.length && !warn ? 1 : 0);
}

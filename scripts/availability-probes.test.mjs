#!/usr/bin/env node
// Static gate over the URL list the scheduled `availability` job in
// .github/workflows/links.yml probes against the live site. That list is
// hand-maintained: nothing else notices when a probed page is renamed or
// removed (the weekly job then fails with a false alarm), when a new canonical
// page is added to sitemap.xml but never probed, or when a directory URL loses
// its trailing slash (GitHub Pages answers 301, which curl without -L reports
// as a failure). Paths under a `PROJECT_SITES` prefix of check-links.sh are
// served on hivecommons.dev by a sibling Pages project repo: they have no
// committed file, so the probe list may name them without resolving to one.
// Every prefix must itself be probed, since nothing else watches those sites.
// runbooks/availability-failure.md restates the probed paths for the on-call
// reader; its intro must name exactly the paths the job probes, or the runbook
// sends them looking at the wrong pages (#378 fixed that drift by hand).
// The probe must also not trust a 200 alone (#439): a parked domain or a
// placeholder page answers 200 with the wrong bytes, so the job keeps each
// fetched body, fails any page but /404.html on check-links.sh's SOFT_404_RE
// (the 404 page is the one page meant to carry not-found wording) and requires
// the homepage to carry the committed index.html's <title>; both markers are
// derived from a checkout in the same job, and the runbook's triage table must
// cover the wrong-content symptom those checks can now report.
// Those checks verify HTML bytes only: a page can pass every one while the
// assets it needs to render are 404'd or wrong on the deployed origin, and
// the only real-browser gate serves the committed tree locally, pre-deploy
// (#484). So the probe must also fetch the homepage's rendering assets —
// every same-origin <link rel="stylesheet"> href in index.html plus every
// same-origin url() those stylesheets reference (the self-hosted fonts) —
// derived from the checkout so the asset list cannot rot, and the runbook
// must say the job probes assets and cover the asset-failure symptom.
// Every probe speaks TLS, so nothing notices when the Pages "Enforce HTTPS"
// toggle is off and the insecure origin serves the site over plain HTTP
// (#502): the job must also fetch the insecure apex origin and require the
// enforcement redirect — a 301/308 whose Location starts with https://, read
// from the response headers — counting the failure into the same summary,
// and the runbook must say the job probes the insecure origin and cover the
// enforcement symptom.
// Those checks still cannot see a removed featured talk (#510): the talks
// are youtube-nocookie.com embeds, and that embed endpoint answers HTTP 200
// with an error player for a video that was deleted or made private, so a
// page probe, a body check and an asset fetch all pass while the section
// that carries the org's external proof points shows YouTube's "Video
// unavailable" frame. The probe must therefore also ask YouTube's oEmbed
// endpoint — the one keyless endpoint that distinguishes playability (200
// for an available video, 400 for a nonexistent id) — about every embedded
// video, with the ids derived from the committed tree so the list cannot
// rot when a talk is added, moved or replaced, an unavailable video
// counting into the job's failure summary, and the runbook saying the job
// probes the talks and covering the unavailable-talk symptom. A video
// published only as a plain watch link is the same failure in another
// shape (#659): the homepage's "Prefer to watch? See how Hive works" link
// and llms.txt's copy of it name a video no embed carries, and the watch
// endpoint also answers HTTP 200 with an error player for a removed id,
// so the derivation must collect every youtube.com/watch?v=<id> id the
// committed pages and llms.txt publish alongside the embed ids. The job's
// shell is GitHub Actions' bash -eo pipefail, so errexit is active inside
// the process substitution feeding the oEmbed loop: each derivation
// pipeline is `|| true`-guarded and the loop fails when it derives
// nothing (the redirect-page and destination probes carry the same
// vacuous-pass guard), or a pipeline that matches nothing would hand the
// loop zero ids and the probe would pass vacuously.
// The probe still stops at the shortcut redirect pages (#487): a visitor
// following a shortcut lands on the page's meta-refresh target — an external
// service none of the probes above requests — so an expired Discord invite
// or a moved Google document kept every 6-hourly check green for up to a
// week (destination reachability was checked only by the weekly, or
// warning-only PR, link check). The job must therefore derive every
// committed redirect page's refresh target from the checkout (reading the
// committed page, not make-redirects.sh's MAP, so a page that drifted from
// the MAP is caught too), HTML-unescape it (the generator escapes & into the
// page), probe each distinct destination, and fail unless it answers one of
// the statuses the workflow's DEST_STATUS_ALLOW entry declares for it — a
// destination with no entry failing rather than being silently skipped, the
// allowlist covering exactly the committed destinations (no stale entries,
// and only 2xx/3xx codes: allowlisting a 4xx or 5xx would allowlist away the
// outage the probe exists to catch), and the runbook saying the job probes
// destinations and covering the failing-destination symptom.
// The probe list's redirect coverage was a hand-listed sample (#648): only
// four of the thirteen shortcut redirect pages make-redirects.sh generates
// were ever requested against the live origin by any check — the destination
// probe (#487) follows the committed pages' refresh targets, never a page's
// own URL, and the build-side check (#464) is pre-deploy — so /meet, /tv,
// /twitch, /calendar and five other MAP paths could 404 on the live origin
// with every 6-hourly check green. The job must therefore derive every
// committed redirect page's own live-origin URL from the checkout (the same
// enumeration the destination probe uses) and probe it through the page loop,
// with the same 200, soft-404-body and slow-origin checks any page gets; this
// gate resolves the loop's $redirect_urls token against the tree so the rules
// see the list the job actually probes, requires every MAP path of
// make-redirects.sh in that resolved list (#120's completeness rule, extended
// from the rollback runbook's four shortcuts to the whole MAP), and the
// runbook names every derived path and covers the stranded-shortcut symptom.
// The gate is one unit split across four files so concurrent PRs stop
// colliding on a single 1750-line file (#561): this file keeps the shared
// parsing helpers, the constants below and the probe-list and runbook-naming
// rules with their fixtures; the response-body checks live in
// availability-probes-content.test.mjs, the rendering-asset and featured-talk
// probes in availability-probes-assets.test.mjs, and the origin-level checks
// (insecure origin, slow origins, shortcut destinations, the live agenda
// doc) in
// availability-probes-origins.test.mjs. The sibling files import the helpers
// and constants from here; every function keeps its export and every test
// moved with the code it covers, so the split changes no behaviour.
// Each rule has a fixture self-test. Zero dependencies.
// Usage: node --test scripts/availability-probes*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync, readdirSync, mkdirSync, writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
// Exported for the three sibling files of the gate (see the header), which
// import them instead of recomputing them, so the whole gate shares one
// notion of where the checkout root and the probed artifacts live.
export const ROOT = join(HERE, "..");
export const SITE_ORIGIN = "https://hivecommons.dev";
export const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
export const CHECKER = join(ROOT, "scripts", "check-links.sh");
export const RUNBOOK = join(ROOT, "runbooks", "availability-failure.md");

// --- parsing ---------------------------------------------------------------

// The `availability` job's `for url in ...; do` word list, backslash
// continuations joined. Returns null when the job or its loop is absent.
export function probedUrls(yaml) {
  const job = /^\s{2}availability:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return null;
  const loop = /for\s+url\s+in\s+([\s\S]*?);\s*do\b/.exec(job[1]);
  if (!loop) return null;
  return loop[1].replace(/\\\r?\n/g, " ").split(/\s+/).filter(Boolean);
}

// The `PROJECT_SITES=( ... )` array of check-links.sh, one path prefix per
// line, optionally enclosed in matching single or double quotes, with trailing
// `# comment` dropped. Returns [] when the array is absent.
export function projectSitePrefixes(sh) {
  const arr = /^PROJECT_SITES=\(\s*$([\s\S]*?)^\)\s*$/m.exec(sh);
  if (!arr) return [];
  return arr[1].split("\n").map((l) => l.replace(/#.*$/, "").trim())
    .map((l) => l.replace(/^(?:"([^"]*)"|'([^']*)')$/, (_, double, single) => double ?? single)).filter(Boolean);
}

export function isProjectSitePath(path, prefixes) {
  const bare = path.replace(/[?#].*$/, "");
  return prefixes.some((prefix) => bare.startsWith(prefix));
}

// Site paths the availability runbook's intro (everything before its first
// `## ` heading) says the job probes: each `/...` code span and each bare
// parenthesised (/...) — the latter is how a project-site path served by a
// sibling repo is written, since doc-paths.test.mjs resolves code spans to
// committed files. Returns the distinct paths in order of first mention.
export function runbookProbedPaths(markdown) {
  const intro = markdown.split(/^## /m)[0];
  const paths = [];
  for (const m of intro.matchAll(/`(\/[^`\s]*)`|\((\/[^()\s]*)\)/g)) {
    const path = m[1] ?? m[2];
    if (!paths.includes(path)) paths.push(path);
  }
  return paths;
}

// Text of the availability loop from `do` to its closing `done`, and what
// follows it. Returns null when the job or the loop is absent.
export function probeLoopParts(yaml) {
  const job = /^\s{2}availability:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return null;
  const loop = /for\s+url\s+in\s+[\s\S]*?;\s*do\b([\s\S]*?)^\s*done\b([\s\S]*)$/m.exec(job[1]);
  return loop ? { body: loop[1], after: loop[2] } : null;
}

// The availability job's whole `run: |` script (preamble and probe loop) with
// the YAML indent stripped, or null when the job or its run block is absent.
// The body-check rules need the preamble, where the expected markers are
// derived from the checkout, not just the loop probeLoopParts returns.
export function availabilityScript(yaml) {
  const job = /^\s{2}availability:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return null;
  const run = /^\s*run:[ \t]*\|[^\n]*\n/m.exec(job[1]);
  if (!run) return null;
  const block = /^((?:[ \t]*\r?\n|[ \t]+\S.*\r?\n?)*)/.exec(job[1].slice(run.index + run[0].length))[1];
  const lines = block.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return null;
  const indent = Math.min(...lines.map((l) => /^\s*/.exec(l)[0].length));
  return lines.map((l) => l.slice(indent)).join("\n") + "\n";
}

export function sitemapLocs(xml) {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]);
}

export function isRedirectPage(html) {
  return /<meta[^>]+http-equiv\s*=\s*["']refresh["']/i.test(html);
}

// Every committed shortcut redirect page's own live-origin URL: each
// index.html in the tree that meta-refreshes (the pages make-redirects.sh
// generates), as a `https://hivecommons.dev/<path>/` directory URL, sorted.
// This models the derivation the availability job runs into $redirect_urls
// (#648), so the gate can check the list the job actually probes.
export function redirectPageUrls(root = ROOT) {
  const urls = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "index.html") {
        const rel = relative(root, dir);
        if (rel === "") continue; // the homepage is not a shortcut redirect
        if (isRedirectPage(readFileSync(full, "utf8"))) urls.push(`${SITE_ORIGIN}/${rel}/`);
      }
    }
  };
  walk(root);
  return urls.sort();
}

// The probe list's word list may name the redirect pages through the
// $redirect_urls variable the availability job derives from the checkout
// (#648) rather than hand-listing them. Resolve that token into the URLs the
// derivation yields for this tree, so the rules below see the list the job
// actually probes; every other word passes through unchanged.
export function resolveProbedUrls(urls, { root = ROOT } = {}) {
  if (!urls) return urls;
  return urls.flatMap((u) => (u === "$redirect_urls" ? redirectPageUrls(root) : [u]));
}

// The shortcut paths make-redirects.sh's MAP generates a redirect page for:
// the [path]="..." keys of the MAP array. Returns [] when the array is absent.
export function mapPaths(sh) {
  const block = /^declare -A MAP=\(\s*$([\s\S]*?)^\)\s*$/m.exec(sh);
  if (!block) return [];
  return [...block[1].matchAll(/\[\s*([^\]\s]+)\s*\]\s*=/g)].map((m) => m[1]);
}

// Committed file a site URL is served from, or null. Directory URLs must carry
// their trailing slash: "/docs" is a 301 on GitHub Pages, not the page.
export function siteUrlToFile(url, root = ROOT) {
  if (url === SITE_ORIGIN) return null;
  if (!url.startsWith(SITE_ORIGIN + "/")) return null;
  const path = url.slice(SITE_ORIGIN.length).replace(/[?#].*$/, "");
  const rel = path === "/" ? "index.html" : path.endsWith("/") ? join(path.slice(1), "index.html") : path.slice(1);
  const full = resolve(root, rel);
  if (!full.startsWith(resolve(root) + "/") || !existsSync(full) || !statSync(full).isFile()) return null;
  return full;
}

// --- rules -----------------------------------------------------------------

export function probeListProblems(urls, { sitemap, root = ROOT, projectSites = [], map = [] }) {
  const problems = [];
  if (!urls || urls.length === 0) return ["availability job has no `for url in ...; do` probe list"];
  if (new Set(urls).size !== urls.length) problems.push("probe list has duplicate URLs");
  let redirects = 0;
  for (const url of urls) {
    if (!url.startsWith("https://")) { problems.push(`${url} is not https`); continue; }
    if (!url.startsWith(SITE_ORIGIN + "/")) { problems.push(`${url} is not under ${SITE_ORIGIN}/`); continue; }
    const path = url.slice(SITE_ORIGIN.length);
    if (/[?#]/.test(path)) problems.push(`${url} carries a query/fragment; probe the bare page`);
    if (!path.endsWith("/") && !/\.[a-z0-9]+$/i.test(path)) {
      problems.push(`${url} is a directory page without its trailing slash (GitHub Pages answers 301, not 200)`);
      continue;
    }
    if (isProjectSitePath(path, projectSites)) continue;
    const file = siteUrlToFile(url, root);
    if (!file) { problems.push(`${url} does not resolve to a committed page`); continue; }
    if (file.endsWith(".html") && isRedirectPage(readFileSync(file, "utf8"))) redirects++;
  }
  for (const loc of sitemap) {
    if (!urls.includes(loc)) problems.push(`canonical page ${loc} (listed in sitemap.xml) is not probed`);
  }
  if (!urls.includes(SITE_ORIGIN + "/404.html")) problems.push(`${SITE_ORIGIN}/404.html is not probed (the error page must serve HTTP 200)`);
  // Feeds stay out of sitemap.xml, so the sitemap rule cannot require it (#631).
  if (!urls.includes(SITE_ORIGIN + "/news/feed.xml")) problems.push(`${SITE_ORIGIN}/news/feed.xml is not probed (the Atom feed must serve HTTP 200)`);
  for (const prefix of projectSites) {
    if (!urls.includes(SITE_ORIGIN + prefix)) problems.push(`project site ${SITE_ORIGIN}${prefix} (a PROJECT_SITES prefix) is not probed`);
  }
  // #120's completeness rule, extended from the rollback runbook's four
  // shortcuts to the whole MAP (#648): every shortcut make-redirects.sh
  // generates must appear in the probe list, so a new shortcut cannot ship
  // unprobed and a removed one cannot leave a stale probe behind.
  for (const path of map) {
    if (!urls.includes(`${SITE_ORIGIN}/${path}/`)) problems.push(`shortcut /${path}/ (a make-redirects.sh MAP entry) is not probed`);
  }
  if (redirects === 0) problems.push("no redirect shortcut page is probed");
  return problems;
}

// The redirect pages' own URLs must be derived, not hand-listed (#648): the
// availability job enumerates the committed meta-refresh pages exactly as the
// destination probe does (#487), maps each to its live-origin URL, and probes
// them through the page loop — the same 200, soft-404-body and slow-origin
// checks any page gets — failing loudly when the derivation finds nothing. A
// hand-listed subset is the gap this closes: the four shortcuts the loop used
// to name left /meet, /tv, /twitch, /calendar and five other MAP paths
// unrequested against the live origin.
export function redirectProbeProblems(yaml) {
  const problems = [];
  if (!/^\s{2}availability:\s*$/m.test(yaml)) return ["links.yml has no availability job"];
  const script = availabilityScript(yaml);
  if (!script) return ["availability job has no `run: |` script to check"];
  const lines = script.split("\n");
  if (!lines.some((l) => l.includes("redirect_urls") && l.includes("grep") && l.includes('http-equiv="refresh"'))) {
    problems.push('the probe does not derive the shortcut redirect pages\' own URLs from the committed tree (grep -rl \'http-equiv="refresh"\'): a hand-listed shortcut sample rots when the MAP changes, and the nine shortcuts the hand-list missed were exactly that (#648)');
  }
  if (!lines.some((l) => l.includes("sed") && l.includes("index") && l.includes(SITE_ORIGIN))) {
    problems.push(`the redirect-page derivation does not map the committed pages to their live-origin URLs (sed ./<path>/index.html → ${SITE_ORIGIN}/<path>/)`);
  }
  const urls = probedUrls(yaml);
  if (!urls || !urls.includes("$redirect_urls")) {
    problems.push('the page loop does not probe the derived redirect pages: $redirect_urls is absent from the `for url in` list, so the redirect pages\' own URLs are never requested against the live origin (#648)');
  }
  if (!lines.some((l) => l.includes("::error::") && /redirect pages found/.test(l))) {
    problems.push("the redirect-page derivation has no empty-derivation guard: with no redirect pages found the probe would pass vacuously");
  }
  return problems;
}

// The probe can now fail on a shortcut redirect page's own URL 404ing on the
// live origin while every other probed page stays green (#648); the runbook's
// triage table must cover that symptom, pointing at a shortcut removed or
// renamed in the MAP without an alias (a stranded old URL) or a deploy
// difference, not at the destination service.
export function runbookRedirectProblems(markdown) {
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /shortcut redirect page/i.test(l) && /404/.test(l))) {
    return ["runbooks/availability-failure.md has no triage row for a shortcut redirect page's own URL failing while every other probed page stays green (the probe now fails on it, #648)"];
  }
  return [];
}

// The runbook intro and the probe list must name the same paths. The homepage
// is probed as the bare `/`, which the prose calls "the homepage" rather than
// spelling out; every other probe must appear verbatim.
export function runbookProblems(urls, markdown) {
  const problems = [];
  const probed = (urls ?? []).filter((u) => u.startsWith(SITE_ORIGIN + "/")).map((u) => u.slice(SITE_ORIGIN.length));
  const named = runbookProbedPaths(markdown);
  const intro = markdown.split(/^## /m)[0];
  if (probed.includes("/") && !/\bhomepage\b/i.test(intro)) problems.push("the job probes the homepage but the runbook intro never says so");
  for (const path of probed) {
    if (path !== "/" && !named.includes(path)) problems.push(`the job probes ${path} but the runbook intro does not name it`);
  }
  for (const path of named) {
    if (!probed.includes(path)) problems.push(`the runbook intro names ${path} but the job does not probe it`);
  }
  return problems;
}

// --- fixtures --------------------------------------------------------------

const GOOD_YAML = `name: x
jobs:
  availability:
    if: github.event_name == 'schedule'
    steps:
      - run: |
          for url in https://hivecommons.dev/ https://hivecommons.dev/stories/ \\
                     https://hivecommons.dev/docs/ https://hivecommons.dev/404.html; do
            curl "$url"
          done
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

test("fixture: the availability loop's word list is extracted with continuations joined", () => {
  assert.deepEqual(probedUrls(GOOD_YAML), [
    `${SITE_ORIGIN}/`, `${SITE_ORIGIN}/stories/`, `${SITE_ORIGIN}/docs/`, `${SITE_ORIGIN}/404.html`,
  ]);
});

test("fixture: a missing availability job or loop yields null", () => {
  assert.equal(probedUrls(GOOD_YAML.replace(/^\s{2}availability:/m, "  other:")), null);
  assert.equal(probedUrls(GOOD_YAML.replace("for url in", "for u in")), null);
});

test("fixture: siteUrlToFile resolves /, directories and bare files, and rejects the bare origin, foreign hosts and traversal", () => {
  assert.equal(siteUrlToFile(SITE_ORIGIN + "/"), join(ROOT, "index.html"));
  assert.equal(siteUrlToFile(SITE_ORIGIN + "/stories/"), join(ROOT, "stories", "index.html"));
  assert.equal(siteUrlToFile(SITE_ORIGIN + "/og.png?v=2#x"), join(ROOT, "og.png"));
  // Unlike page-meta's resolver, the bare origin is not the home page here: a
  // probe URL must carry its trailing slash or curl sees a 301, not the page.
  assert.equal(siteUrlToFile(SITE_ORIGIN), null);
  assert.equal(siteUrlToFile("https://docs.hivecommons.dev/"), null);
  assert.equal(siteUrlToFile(SITE_ORIGIN + "/../scripts/availability-probes.test.mjs"), null);
  assert.equal(siteUrlToFile(SITE_ORIGIN + "/definitely-not-a-page/"), null);
});

const CHECKER_FIXTURE = `SOFT_404_RE="x"

PROJECT_SITES=(
  /software-factory/   # hivecommons/software-factory

  /other-site/
)

is_project_site_path() {
  :
}
`;

test("fixture: PROJECT_SITES prefixes are read from check-links.sh with comments and blank lines dropped", () => {
  assert.deepEqual(projectSitePrefixes(CHECKER_FIXTURE), ["/software-factory/", "/other-site/"]);
  assert.deepEqual(projectSitePrefixes(CHECKER_FIXTURE.replace("PROJECT_SITES=(", "OTHER=(")), []);
  assert.deepEqual(projectSitePrefixes("PROJECT_SITES=(\n)\n"), []);
});

const QUOTED_CHECKER_FIXTURE = `PROJECT_SITES=(
  '/single-quoted/'   # single quotes

  "/double-quoted/"   # double quotes
  /unquoted/         # unquoted entries still work
)
`;

test("fixture: PROJECT_SITES accepts whole-entry single and double quotes alongside unquoted prefixes", () => {
  assert.deepEqual(projectSitePrefixes(QUOTED_CHECKER_FIXTURE), ["/single-quoted/", "/double-quoted/", "/unquoted/"]);
});

test("fixture: PROJECT_SITES leaves unmatched or mismatched quotes intact", () => {
  const prefixes = projectSitePrefixes(`PROJECT_SITES=(
  '/unmatched-single/
  "/unmatched-double/
  '/mismatched/"
)
`);
  assert.deepEqual(prefixes, ["'/unmatched-single/", '"/unmatched-double/', "'/mismatched/\""]);
  for (const path of ["/unmatched-single/", "/unmatched-double/", "/mismatched/"]) {
    assert.equal(isProjectSitePath(path, prefixes), false);
  }
});

test("fixture: isProjectSitePath matches a prefix, ignores query/fragment, and rejects a near-miss", () => {
  const prefixes = ["/software-factory/"];
  assert.equal(isProjectSitePath("/software-factory/", prefixes), true);
  assert.equal(isProjectSitePath("/software-factory/?flow=spek#top", prefixes), true);
  assert.equal(isProjectSitePath("/software-factory/deep/", prefixes), true);
  assert.equal(isProjectSitePath("/software-factory-notes/", prefixes), false);
  assert.equal(isProjectSitePath("/software-factory/", []), false);
});

test("fixture: isProjectSitePath recognizes parsed quoted prefixes and rejects near-misses", () => {
  const prefixes = projectSitePrefixes(QUOTED_CHECKER_FIXTURE);
  for (const prefix of ["/single-quoted/", "/double-quoted/", "/unquoted/"]) {
    assert.equal(isProjectSitePath(prefix, prefixes), true);
    assert.equal(isProjectSitePath(prefix + "deep/?x=1#top", prefixes), true);
    assert.equal(isProjectSitePath(prefix.slice(0, -1) + "-notes/", prefixes), false);
  }
});

test("fixture: sitemap <loc> values are extracted", () => {
  assert.deepEqual(sitemapLocs(`<urlset><url><loc> ${SITE_ORIGIN}/ </loc></url><url><loc>${SITE_ORIGIN}/a/</loc></url></urlset>`), [
    `${SITE_ORIGIN}/`, `${SITE_ORIGIN}/a/`,
  ]);
});

const FIXTURE_SITEMAP = [`${SITE_ORIGIN}/`, `${SITE_ORIGIN}/stories/`];
const GOOD_LIST = [`${SITE_ORIGIN}/`, `${SITE_ORIGIN}/stories/`, `${SITE_ORIGIN}/docs/`, `${SITE_ORIGIN}/llms.txt`, `${SITE_ORIGIN}/sitemap.xml`, `${SITE_ORIGIN}/robots.txt`, `${SITE_ORIGIN}/404.html`, `${SITE_ORIGIN}/news/feed.xml`];

test("fixture: a list without the Atom feed is reported", () => {
  const p = probeListProblems(GOOD_LIST.filter((u) => !u.endsWith("/news/feed.xml")), { sitemap: FIXTURE_SITEMAP });
  assert.deepEqual(p, [`${SITE_ORIGIN}/news/feed.xml is not probed (the Atom feed must serve HTTP 200)`]);
});

test("fixture: a list covering the sitemap, 404.html, the feed and a redirect passes", () => {
  assert.deepEqual(probeListProblems(GOOD_LIST, { sitemap: FIXTURE_SITEMAP }), []);
});

test("fixture: every MAP path must appear in the probe list, and a MAP-covered list passes", () => {
  // GOOD_LIST probes /docs/, so a MAP naming it passes and one naming an
  // unprobed shortcut is reported — the #648 completeness rule.
  assert.deepEqual(probeListProblems(GOOD_LIST, { sitemap: FIXTURE_SITEMAP, map: ["docs"] }), []);
  const p = probeListProblems(GOOD_LIST, { sitemap: FIXTURE_SITEMAP, map: ["docs", "meet", "tv"] });
  assert.deepEqual(p, [
    `shortcut /meet/ (a make-redirects.sh MAP entry) is not probed`,
    `shortcut /tv/ (a make-redirects.sh MAP entry) is not probed`,
  ]);
});

test("fixture: redirectPageUrls walks a tree and keeps only meta-refresh index.html pages as directory URLs", () => {
  const root = mkdtempSync(join(tmpdir(), "redirect-urls-"));
  try {
    writeFileSync(join(root, "index.html"), "<!doctype html><title>home</title>\n");
    mkdirSync(join(root, "meet"));
    writeFileSync(join(root, "meet", "index.html"), '<meta http-equiv="refresh" content="0; url=https://example.com/x">\n');
    mkdirSync(join(root, "stories"));
    writeFileSync(join(root, "stories", "index.html"), "<!doctype html><title>a content page</title>\n");
    mkdirSync(join(root, "nested"));
    writeFileSync(join(root, "nested", "page.html"), "<meta http-equiv=\"refresh\" content=\"0; url=https://example.com/y\">\n");
    assert.deepEqual(redirectPageUrls(root), [`${SITE_ORIGIN}/meet/`]);
    assert.deepEqual(resolveProbedUrls([`${SITE_ORIGIN}/`, "$redirect_urls"], { root }), [`${SITE_ORIGIN}/`, `${SITE_ORIGIN}/meet/`]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fixture: resolveProbedUrls passes non-token words through and keeps null null", () => {
  assert.deepEqual(resolveProbedUrls([`${SITE_ORIGIN}/404.html`], { root: ROOT }), [`${SITE_ORIGIN}/404.html`]);
  assert.deepEqual(resolveProbedUrls(null), null);
  // The token against the real tree expands to the committed redirect pages.
  const expanded = resolveProbedUrls(["$redirect_urls"]);
  assert.ok(expanded.length >= 4, `expected the committed tree to hold several redirect pages, got ${expanded.length}`);
  for (const url of expanded) {
    assert.ok(url.startsWith(SITE_ORIGIN + "/"), url);
    const file = siteUrlToFile(url);
    assert.ok(file, `${url} does not resolve to a committed page`);
    assert.ok(isRedirectPage(readFileSync(file, "utf8")), `${url} does not resolve to a redirect page`);
  }
});

test("fixture: mapPaths reads the MAP keys and returns [] without the array", () => {
  assert.deepEqual(mapPaths('declare -A MAP=(\n  [tv]="https://a|b"\n  [join_us]="https://c|d"\n)\n'), ["tv", "join_us"]);
  assert.deepEqual(mapPaths("MAP=()\n"), []);
});

test("fixture: an empty or absent list is reported", () => {
  assert.equal(probeListProblems(null, { sitemap: [] }).length, 1);
  assert.equal(probeListProblems([], { sitemap: [] }).length, 1);
});

test("fixture: a probed URL with no committed page is reported", () => {
  const p = probeListProblems([...GOOD_LIST, `${SITE_ORIGIN}/nope/`], { sitemap: FIXTURE_SITEMAP });
  assert.ok(p.some((x) => x.includes("/nope/ does not resolve")), p.join("\n"));
});

test("fixture: a project-site URL is accepted without a committed page only when its prefix is declared", () => {
  const projectSites = ["/software-factory/"];
  const probed = [...GOOD_LIST, `${SITE_ORIGIN}/software-factory/`];
  assert.deepEqual(probeListProblems(probed, { sitemap: FIXTURE_SITEMAP, projectSites }), []);
  const undeclared = probeListProblems(probed, { sitemap: FIXTURE_SITEMAP });
  assert.ok(undeclared.some((x) => x.includes("/software-factory/ does not resolve")), undeclared.join("\n"));
  const nearMiss = probeListProblems([...GOOD_LIST, `${SITE_ORIGIN}/software-factory-notes/`], { sitemap: FIXTURE_SITEMAP, projectSites });
  assert.ok(nearMiss.some((x) => x.includes("/software-factory-notes/ does not resolve")), nearMiss.join("\n"));
  // The shape rules still apply: a project-site directory URL needs its slash and no query.
  const noSlash = probeListProblems([...GOOD_LIST, `${SITE_ORIGIN}/software-factory`], { sitemap: FIXTURE_SITEMAP, projectSites });
  assert.ok(noSlash.some((x) => x.includes("/software-factory is a directory page without its trailing slash")), noSlash.join("\n"));
  const query = probeListProblems([...GOOD_LIST, `${SITE_ORIGIN}/software-factory/?flow=spek`], { sitemap: FIXTURE_SITEMAP, projectSites });
  assert.ok(query.some((x) => x.includes("/software-factory/?flow=spek carries a query/fragment")), query.join("\n"));
});

test("fixture: project-site probes accept parsed single-quoted and double-quoted prefixes", () => {
  const projectSites = projectSitePrefixes(QUOTED_CHECKER_FIXTURE);
  const probed = [...GOOD_LIST, `${SITE_ORIGIN}/single-quoted/`, `${SITE_ORIGIN}/double-quoted/`, `${SITE_ORIGIN}/unquoted/`];
  assert.deepEqual(probeListProblems(probed, { sitemap: FIXTURE_SITEMAP, projectSites }), []);
});

test("fixture: every PROJECT_SITES prefix must be probed", () => {
  const projectSites = ["/software-factory/", "/other-site/"];
  const p = probeListProblems([...GOOD_LIST, `${SITE_ORIGIN}/software-factory/`, `${SITE_ORIGIN}/other-site/deep/`], { sitemap: FIXTURE_SITEMAP, projectSites });
  assert.deepEqual(p, [`project site ${SITE_ORIGIN}/other-site/ (a PROJECT_SITES prefix) is not probed`]);
});

test("fixture: a directory URL without its trailing slash is reported", () => {
  const p = probeListProblems([...GOOD_LIST, `${SITE_ORIGIN}/code`], { sitemap: FIXTURE_SITEMAP });
  assert.ok(p.some((x) => x.includes("trailing slash")), p.join("\n"));
});

test("fixture: a canonical page missing from the probe list is reported", () => {
  const p = probeListProblems(GOOD_LIST.filter((u) => !u.endsWith("/stories/")), { sitemap: FIXTURE_SITEMAP });
  assert.ok(p.some((x) => x.includes("/stories/ (listed in sitemap.xml) is not probed")), p.join("\n"));
});

test("fixture: missing 404.html probe, missing redirect probe, duplicates and foreign origins are reported", () => {
  const no404 = probeListProblems(GOOD_LIST.filter((u) => !u.endsWith("404.html")), { sitemap: FIXTURE_SITEMAP });
  assert.ok(no404.some((x) => x.includes("404.html is not probed")), no404.join("\n"));
  const noRedirect = probeListProblems(GOOD_LIST.filter((u) => !u.endsWith("/docs/")), { sitemap: FIXTURE_SITEMAP });
  assert.ok(noRedirect.some((x) => x.includes("no redirect shortcut page")), noRedirect.join("\n"));
  const dup = probeListProblems([...GOOD_LIST, `${SITE_ORIGIN}/`], { sitemap: FIXTURE_SITEMAP });
  assert.ok(dup.some((x) => x.includes("duplicate")), dup.join("\n"));
  const foreign = probeListProblems([...GOOD_LIST, "https://example.com/", "http://hivecommons.dev/"], { sitemap: FIXTURE_SITEMAP });
  assert.ok(foreign.some((x) => x.includes("example.com/ is not under")), foreign.join("\n"));
  assert.ok(foreign.some((x) => x.includes("http://hivecommons.dev/ is not https")), foreign.join("\n"));
  const query = probeListProblems([...GOOD_LIST, `${SITE_ORIGIN}/stories/?x=1`], { sitemap: FIXTURE_SITEMAP });
  assert.ok(query.some((x) => x.includes("query/fragment")), query.join("\n"));
});

const GOOD_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage, \`/stories/\`, the \`/docs/\` shortcut redirect,
\`/llms.txt\`, \`/sitemap.xml\`, \`/robots.txt\`, \`/404.html\`, \`/news/feed.xml\` and
the project site (/software-factory/) over HTTPS. See the [rollback runbook](release-rollback.md)
and the workflow (\`.github/workflows/links.yml\`).

## Who is affected

Every visitor to \`https://hivecommons.dev/\` and \`/stories/\`; also \`/never-probed/\`.
`;
const GOOD_RUNBOOK_LIST = [...GOOD_LIST, `${SITE_ORIGIN}/software-factory/`];

test("fixture: runbook probe paths are the intro's /-prefixed code spans and bare (/...) parentheticals, deduplicated, up to the first ## heading", () => {
  assert.deepEqual(runbookProbedPaths(GOOD_RUNBOOK), ["/stories/", "/docs/", "/llms.txt", "/sitemap.xml", "/robots.txt", "/404.html", "/news/feed.xml", "/software-factory/"]);
  assert.deepEqual(runbookProbedPaths("Intro names \`/a/\` twice: \`/a/\` and (/a/), plus \`a/b\`, \`.github/x\`, (b/) and (/sp ace/).\n"), ["/a/"]);
  assert.deepEqual(runbookProbedPaths("No headings and no paths.\n"), []);
});

test("fixture: a runbook naming exactly the probed paths (and the homepage in prose) passes", () => {
  assert.deepEqual(runbookProblems(GOOD_RUNBOOK_LIST, GOOD_RUNBOOK), []);
  // Without a homepage probe the prose need not mention it; foreign URLs are ignored here (probeListProblems reports them).
  assert.deepEqual(runbookProblems([...GOOD_RUNBOOK_LIST.filter((u) => u !== SITE_ORIGIN + "/"), "https://example.com/"], GOOD_RUNBOOK.replace("live homepage", "live site")), []);
  assert.deepEqual(runbookProblems(null, "Nothing here.\n"), []);
});

test("fixture: a probed path the runbook omits, a runbook path the job dropped, and an unmentioned homepage are each reported", () => {
  const omitted = runbookProblems([...GOOD_RUNBOOK_LIST, `${SITE_ORIGIN}/.well-known/security.txt`], GOOD_RUNBOOK);
  assert.deepEqual(omitted, ["the job probes /.well-known/security.txt but the runbook intro does not name it"]);
  const dropped = runbookProblems(GOOD_RUNBOOK_LIST.filter((u) => !u.endsWith("/robots.txt")), GOOD_RUNBOOK);
  assert.deepEqual(dropped, ["the runbook intro names /robots.txt but the job does not probe it"]);
  const noHome = runbookProblems(GOOD_RUNBOOK_LIST, GOOD_RUNBOOK.replace("live homepage", "live site"));
  assert.deepEqual(noHome, ["the job probes the homepage but the runbook intro never says so"]);
  // A path only named after the first ## heading does not count as a probe claim.
  assert.ok(!runbookProblems(GOOD_RUNBOOK_LIST, GOOD_RUNBOOK).some((x) => x.includes("/never-probed/")));
});

const REDIRECT_CHECK_YAML = `name: x
jobs:
  availability:
    if: github.event_name == 'schedule'
    steps:
      - name: Check live Pages availability
        run: |
          redirect_urls="$(grep -rl 'http-equiv="refresh"' --include='index.html' --exclude-dir=.git . \\
            | sed -e 's|^\\./||' -e 's|/index\\.html$|/|' -e 's|^|https://hivecommons.dev/|' | sort)"
          if [[ -z "$redirect_urls" ]]; then
            echo "::error::No shortcut redirect pages found in the checkout: the redirect-page probe would pass vacuously (#648)"
            exit 1
          fi
          for url in https://hivecommons.dev/ $redirect_urls; do
            curl "$url"
          done
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

test("fixture: a probe that derives the redirect pages' own URLs into the page loop passes", () => {
  assert.deepEqual(redirectProbeProblems(REDIRECT_CHECK_YAML), []);
});

test("fixture: a hand-listed shortcut sample, a dropped loop reference, a missing mapping and a missing vacuous guard are reported", () => {
  const hardcoded = REDIRECT_CHECK_YAML.replace(
    /redirect_urls="\$\(grep[\s\S]*?sort\)"/,
    'redirect_urls="https://hivecommons.dev/docs/ https://hivecommons.dev/join/"',
  );
  const pHard = redirectProbeProblems(hardcoded);
  // The replacement drops the whole derivation, sed mapping included, so both
  // derivation problems fire together.
  assert.deepEqual(pHard, [
    'the probe does not derive the shortcut redirect pages\' own URLs from the committed tree (grep -rl \'http-equiv="refresh"\'): a hand-listed shortcut sample rots when the MAP changes, and the nine shortcuts the hand-list missed were exactly that (#648)',
    `the redirect-page derivation does not map the committed pages to their live-origin URLs (sed ./<path>/index.html → ${SITE_ORIGIN}/<path>/)`,
  ], pHard.join("\n"));
  const noLoopRef = redirectProbeProblems(REDIRECT_CHECK_YAML.replace("for url in https://hivecommons.dev/ $redirect_urls; do", "for url in https://hivecommons.dev/; do"));
  assert.deepEqual(noLoopRef, [
    'the page loop does not probe the derived redirect pages: $redirect_urls is absent from the `for url in` list, so the redirect pages\' own URLs are never requested against the live origin (#648)',
  ], noLoopRef.join("\n"));
  const noMapping = redirectProbeProblems(REDIRECT_CHECK_YAML.replace(/^ *\| sed -e 's\|\^\\\.\/.*\n/m, ""));
  assert.ok(noMapping.some((x) => x.includes("does not map the committed pages to their live-origin URLs")), noMapping.join("\n"));
  const noGuard = redirectProbeProblems(REDIRECT_CHECK_YAML.replace(/          if \[\[ -z "\$redirect_urls" \]\]; then\n(?:.*\n){3}/, ""));
  assert.ok(noGuard.some((x) => x.includes("no empty-derivation guard")), noGuard.join("\n"));
});

test("fixture: an absent availability job or run block is reported, not crashed on", () => {
  assert.deepEqual(redirectProbeProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n"), ["links.yml has no availability job"]);
  const noRun = REDIRECT_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  assert.deepEqual(redirectProbeProblems(noRun), ["availability job has no `run: |` script to check"]);
});

const REDIRECT_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage and every shortcut redirect page the
committed tree defines, derived from the checkout.

## Likely causes and fixes

| Symptom | Cause | Action |
|---|---|---|
| 5xx | degradation | wait |
| A shortcut redirect page's own URL returns 404 while every other probed page stays 200 | the shortcut was removed or renamed without an alias | re-add the old path as a MAP alias |
`;

test("fixture: a runbook covering the stranded-shortcut symptom passes and a missing row is reported", () => {
  assert.deepEqual(runbookRedirectProblems(REDIRECT_RUNBOOK), []);
  const noRow = runbookRedirectProblems(REDIRECT_RUNBOOK.replace("| A shortcut redirect page's own URL returns 404 while every other probed page stays 200 | the shortcut was removed or renamed without an alias | re-add the old path as a MAP alias |\n", ""));
  assert.deepEqual(noRow, ["runbooks/availability-failure.md has no triage row for a shortcut redirect page's own URL failing while every other probed page stays green (the probe now fails on it, #648)"], noRow.join("\n"));
});

// --- the real workflow -----------------------------------------------------

test("check-links.sh declares at least one PROJECT_SITES prefix and each is a /-delimited directory path", () => {
  const prefixes = projectSitePrefixes(readFileSync(CHECKER, "utf8"));
  assert.ok(prefixes.includes("/software-factory/"), `the homepage embeds /software-factory/; parsed: ${JSON.stringify(prefixes)}`);
  for (const prefix of prefixes) assert.match(prefix, /^\/[^\s/]+(\/[^\s/]+)*\/$/, `${prefix} is not a /-delimited directory prefix`);
});

test("links.yml availability job probes every canonical page, project site, 404.html and every MAP shortcut, each a committed page or a project-site path", () => {
  // $redirect_urls (the redirect pages derived from the checkout, #648) is
  // resolved against this tree so the rules see the list the job probes.
  const urls = resolveProbedUrls(probedUrls(readFileSync(WORKFLOW, "utf8")));
  const sitemap = sitemapLocs(readFileSync(join(ROOT, "sitemap.xml"), "utf8"));
  const projectSites = projectSitePrefixes(readFileSync(CHECKER, "utf8"));
  const map = mapPaths(readFileSync(join(ROOT, "make-redirects.sh"), "utf8"));
  assert.deepEqual(
    probeListProblems(urls, { sitemap, projectSites, map }),
    [],
    "the availability probe list in .github/workflows/links.yml drifted from the committed site (fixing it needs a workflow edit)",
  );
});

test("links.yml availability loop probes every shortcut redirect page's own URL, derived from the checkout", () => {
  assert.deepEqual(
    redirectProbeProblems(readFileSync(WORKFLOW, "utf8")),
    [],
    "the availability probe no longer requests the shortcut redirect pages' own live-origin URLs: a MAP rename or removal that strands the old URL, or a serving difference on those paths, passes every 6-hourly check green (#648)",
  );
});

test("the redirect pages the probe derives are exactly make-redirects.sh's MAP", () => {
  // check-redirects.sh pins the MAP and the committed pages together; this
  // pins the probe's derived list to the same MAP, so the gate's model of the
  // derivation cannot drift from what the job enumerates.
  const map = mapPaths(readFileSync(join(ROOT, "make-redirects.sh"), "utf8"));
  assert.deepEqual(
    redirectPageUrls(),
    map.map((p) => `${SITE_ORIGIN}/${p}/`).sort(),
    "the committed redirect pages and make-redirects.sh's MAP disagree (run ./make-redirects.sh), or the gate's model of the probe's derivation has drifted",
  );
});

test("runbooks/availability-failure.md names exactly the paths the links.yml availability job probes", () => {
  const urls = resolveProbedUrls(probedUrls(readFileSync(WORKFLOW, "utf8")));
  assert.deepEqual(
    runbookProblems(urls, readFileSync(RUNBOOK, "utf8")),
    [],
    "the availability runbook's probe list drifted from .github/workflows/links.yml; update the runbook intro (or, if a probe was dropped, the workflow)",
  );
});

test("runbooks/availability-failure.md covers a shortcut redirect page's own URL failing", () => {
  assert.deepEqual(runbookRedirectProblems(readFileSync(RUNBOOK, "utf8")), []);
});

test("fixture: probeLoopParts separates the loop body from the code after done", () => {
  const yaml = "jobs:\n  availability:\n    steps:\n      - run: |\n          for url in a b; do\n            exit 1\n          done\n          exit 2\n";
  const parts = probeLoopParts(yaml);
  assert.match(parts.body, /exit 1/);
  assert.match(parts.after, /exit 2/);
  assert.equal(probeLoopParts("jobs:\n  other:\n"), null);
  assert.equal(probeLoopParts("jobs:\n  availability:\n    steps:\n      - run: curl -fsS a\n"), null, "job without a for-loop");
});

test("links.yml availability loop probes every URL: `exit` only after `done`, never inside the loop", () => {
  const parts = probeLoopParts(readFileSync(WORKFLOW, "utf8"));
  assert.ok(parts, "availability job has no `for url in ...; do ... done` loop");
  assert.doesNotMatch(parts.body, /^[^#\n]*\bexit\b/m, "exit inside the loop stops at the first failing URL; count failures and exit after done");
  assert.match(parts.after, /\bexit\s+1\b/, "the job must still fail after done when any probe failed");
});

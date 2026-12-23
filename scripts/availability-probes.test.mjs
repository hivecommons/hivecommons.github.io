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
// Every URL the loop probes is on the apex origin, and check-links.sh
// normalizes www URLs to the apex, so nothing watched the non-apex origin
// visitors actually type (#496): www.hivecommons.dev resolved to the Pages
// servers while the edge presented the *.github.io certificate — a browser
// security error for every www visitor before any HTTP response, with every
// scheduled check green. The job must also probe the www origin and fail
// unless it answers over valid TLS with Pages' redirect to the apex, and
// the runbook must name that probe and cover the symptom.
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
// probes the talks and covering the unavailable-talk symptom.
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
// Each rule has a fixture self-test. Zero dependencies.
// Usage: node --test scripts/availability-probes.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const SITE_ORIGIN = "https://hivecommons.dev";
const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const CHECKER = join(ROOT, "scripts", "check-links.sh");
const RUNBOOK = join(ROOT, "runbooks", "availability-failure.md");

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

export function probeListProblems(urls, { sitemap, root = ROOT, projectSites = [] }) {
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
  for (const prefix of projectSites) {
    if (!urls.includes(SITE_ORIGIN + prefix)) problems.push(`project site ${SITE_ORIGIN}${prefix} (a PROJECT_SITES prefix) is not probed`);
  }
  if (redirects === 0) problems.push("no redirect shortcut page is probed");
  return problems;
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

// A 200 is not proof the right bytes were served (#439): a parked domain or a
// placeholder page answers 200 too. The probe must keep each fetched body and
// fail on wrong content, with both expected markers derived from the checkout
// in the same job so they cannot rot when the page or the pattern is edited:
// the soft-404 pattern comes from scripts/check-links.sh (one definition, not
// a second copy in the workflow) and is applied to every probed page but
// /404.html, the one page meant to carry not-found wording; the homepage must
// carry the committed index.html's <title>.
export function bodyCheckProblems(yaml, { checker, indexHtml } = {}) {
  const problems = [];
  const job = /^\s{2}availability:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return ["links.yml has no availability job"];
  if (!/uses:\s*["']?actions\/checkout@/.test(job[1])) {
    problems.push("availability job does not check out the repository: the homepage <title> and the soft-404 pattern are read from the committed tree");
  }
  const script = availabilityScript(yaml);
  if (!script) return [...problems, "availability job has no `run: |` script to check"];
  if (/--output\s+\/dev\/null/.test(script)) {
    problems.push("the probe discards the response body (--output /dev/null): a wrong-content 200 passes the status check");
  }
  if (!/SOFT_404_RE=.*check-links\.sh/.test(script)) {
    problems.push("the probe does not derive SOFT_404_RE from scripts/check-links.sh (one definition; a copy hardcoded in the workflow rots)");
  }
  // Lines applying SOFT_404_RE to a stylesheet (the rendering-asset probe,
  // #484) carry the `*.css` scope and are not page probes: no 404.html skip
  // applies to them.
  const softLines = script.split("\n").filter((l) => l.includes('grep -Eq "$SOFT_404_RE"') && !l.includes("*.css"));
  if (!softLines.length) {
    problems.push('the probe does not apply SOFT_404_RE to the fetched page body (grep -Eq "$SOFT_404_RE")');
  }
  for (const line of softLines) {
    if (!/!=.*404\.html/.test(line)) {
      problems.push("the soft-404 check must skip /404.html, the one probed page meant to carry not-found wording");
    }
  }
  if (!/expected_title=.*index\.html/.test(script)) {
    problems.push("the probe does not derive the homepage's expected <title> from the committed index.html");
  }
  const titleLines = script.split("\n").filter((l) => /grep[^\n]*<title>\$expected_title<\/title>/.test(l));
  if (!titleLines.length) {
    problems.push("the probe does not assert that the homepage body carries the expected <title>");
  }
  for (const line of titleLines) {
    if (!/==[^\n]*https:\/\/hivecommons\.dev\//.test(line)) {
      problems.push("the <title> assertion must be scoped to the homepage probe (== https://hivecommons.dev/)");
    }
  }
  if (checker !== undefined && !/^SOFT_404_RE="[^"]+"/m.test(checker)) {
    problems.push('scripts/check-links.sh no longer defines SOFT_404_RE="..."; the workflow derivation and this rule both need it');
  }
  if (indexHtml !== undefined && !/<title>[^<]*<\/title>/.test(indexHtml)) {
    problems.push("index.html has no <title> for the probe to require on the live homepage");
  }
  return problems;
}

// The probe can now fail on a 200 with wrong content; the runbook's triage
// table must tell the on-call what that symptom is and what to do about it.
export function runbookWrongContentProblems(markdown) {
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /200 with wrong content/i.test(l))) {
    return ["runbooks/availability-failure.md has no triage row for a 200 with wrong content (the probe now fails on it)"];
  }
  return [];
}

// --- rendering assets (#484) ------------------------------------------------

// The homepage's same-origin stylesheet hrefs: the href of every
// <link rel="stylesheet"> whose value is root-relative. A stylesheet on
// another origin is check-links.sh's external-link job, not a rendering
// asset of ours the live probe must fetch.
export function indexStylesheetHrefs(html) {
  const hrefs = [];
  for (const tag of html.matchAll(/<link\b[^>]*>/gi)) {
    if (!/\brel\s*=\s*["']stylesheet["']/i.test(tag[0])) continue;
    const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag[0]);
    if (href && /^\/[^/]/.test(href[1])) hrefs.push(href[1]);
  }
  return hrefs;
}

// The same-origin file paths a stylesheet references through url(): the
// self-hosted fonts. Data: URIs (quoted or not) and non-root-relative refs
// are not live-site paths to probe. A quoted data: URI containing quote
// characters does not match at all, which drops it the same way.
export function stylesheetUrlPaths(css) {
  return [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)]
    .map((m) => m[1])
    .filter((p) => /^\/[^/]/.test(p) && !p.startsWith("data:"));
}

// A 200 page with the right <title> still renders unstyled or non-functional
// when the assets it needs are 404'd or wrong on the deployed origin (#484):
// the viewport job renders the committed tree from a local server, pre-deploy,
// so it cannot see a live-only break. The availability job must therefore
// also fetch the homepage's rendering assets, derived from the checkout the
// way the body markers are so the list cannot rot: every same-origin
// <link rel="stylesheet"> href in index.html plus every same-origin url()
// those stylesheets reference (the self-hosted fonts). Each asset is probed
// for 200 with a non-empty body; a stylesheet is additionally checked against
// the soft-404 pattern (an error page served where CSS belongs is the
// wrong-content asset shape), and an asset failure must count into the job's
// failure summary. With root set, every derived path must also resolve to a
// committed file: the derivation reads the checkout, so a href or url()
// naming a missing file is drift this gate reports.
export function assetProbeProblems(yaml, { indexHtml, cssFiles = {}, root = null } = {}) {
  const problems = [];
  if (!/^\s{2}availability:\s*$/m.test(yaml)) return ["links.yml has no availability job"];
  const script = availabilityScript(yaml);
  if (!script) return ["availability job has no `run: |` script to check"];
  const lines = script.split("\n");
  if (!lines.some((l) => l.includes("sed") && l.includes('rel="stylesheet"') && l.includes("index.html"))) {
    problems.push('the probe does not derive the homepage\'s stylesheet hrefs from the committed index.html (a hardcoded asset list rots when a stylesheet is added or renamed)');
  }
  if (!lines.some((l) => l.includes("sed") && l.includes("url("))) {
    problems.push("the probe does not derive the url() references (the self-hosted fonts) from the committed stylesheets");
  }
  if (!lines.some((l) => l.includes("grep") && l.includes("^/[^/]"))) {
    problems.push("the asset derivation does not keep only same-origin root-relative paths (grep -E '^/[^/]'): a data: URI or foreign-origin url() would be probed as a live path");
  }
  if (!lines.some((l) => l.includes("::error::Live asset"))) {
    problems.push("the probe reports no Live asset errors: a 404'd or wrong-content rendering asset would pass silently");
  }
  if (!lines.some((l) => l.includes('! -s "$body"'))) {
    problems.push('the asset probe does not fail on an empty body ([[ ! -s "$body" ]]): a 200 with no bytes is a broken asset');
  }
  if (!lines.some((l) => l.includes("*.css") && l.includes("SOFT_404_RE"))) {
    problems.push("the asset probe does not apply SOFT_404_RE to stylesheets (an error page served where CSS belongs is the wrong-content asset shape)");
  }
  if (!/probed \+ asset_probed/.test(script)) {
    problems.push("the final failure summary does not count the probed rendering assets alongside the pages");
  }
  if (indexHtml !== undefined) {
    const hrefs = indexStylesheetHrefs(indexHtml);
    if (!hrefs.length) {
      problems.push('index.html declares no same-origin <link rel="stylesheet"> href for the probe to fetch');
    }
    if (root !== null) {
      for (const href of hrefs) {
        if (!siteUrlToFile(SITE_ORIGIN + href, root)) {
          problems.push(`${href} (a stylesheet index.html links) is not a committed file`);
        }
      }
    }
    for (const href of Object.keys(cssFiles)) {
      for (const p of stylesheetUrlPaths(cssFiles[href])) {
        if (root !== null && !siteUrlToFile(SITE_ORIGIN + p, root)) {
          problems.push(`${p} (referenced by ${href}) is not a committed file`);
        }
      }
    }
  }
  return problems;
}

// The probe can now fail on a 404'd, empty or wrong-content rendering asset;
// the runbook intro must say the job fetches assets (not only pages) and its
// triage table must cover the symptom.
export function runbookAssetProblems(markdown) {
  const problems = [];
  const intro = markdown.split(/^## /m)[0];
  if (!/rendering asset|stylesheet/i.test(intro)) {
    problems.push("the runbook intro does not say the availability job also probes the homepage's rendering assets (its stylesheet and fonts)");
  }
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /asset/i.test(l) && /404|empty|wrong/i.test(l))) {
    problems.push("runbooks/availability-failure.md has no triage row for a 404'd, empty or wrong-content rendering asset (the probe now fails on it)");
  }
  return problems;
}

// --- featured talks (#510) ---------------------------------------------------

// The YouTube video ids a page embeds: the id half of every
// youtube-nocookie.com/embed/<id> reference, deduplicated, in order of
// first mention.
export function embeddedVideoIds(html) {
  const ids = [];
  for (const m of html.matchAll(/youtube-nocookie\.com\/embed\/([A-Za-z0-9_-]+)/g)) {
    if (!ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

// A YouTube embed answers HTTP 200 with an error player for a video that was
// deleted or made private (#510), so no page, body or asset check can see a
// removed talk. The probe must also ask YouTube's oEmbed endpoint — the one
// keyless endpoint that distinguishes playability (200 for an available
// video, 400 for a nonexistent id) — about every embedded video, with the
// ids derived from the committed tree the way the body markers and the
// rendering-asset list are (a hardcoded id list rots when a talk is added,
// moved or replaced), an unavailable video reported as an error, and the
// probed talks counted into the job's failure summary. With htmlFiles set,
// every embed reference in those pages must carry an id the derivation's
// grep pattern can extract, so an embed src that drifts out of that shape
// cannot silently leave the probe with nothing to check.
export function videoProbeProblems(yaml, { htmlFiles = {} } = {}) {
  const problems = [];
  if (!/^\s{2}availability:\s*$/m.test(yaml)) return ["links.yml has no availability job"];
  const script = availabilityScript(yaml);
  if (!script) return ["availability job has no `run: |` script to check"];
  const lines = script.split("\n");
  if (!lines.some((l) => l.includes("grep") && /youtube-nocookie(\\)?\.com\/embed/.test(l))) {
    problems.push("the probe does not derive the embedded YouTube video ids from the committed tree (a hardcoded id list rots when a talk is added, moved or replaced)");
  }
  if (!lines.some((l) => l.includes("youtube.com/oembed"))) {
    problems.push("the probe does not ask YouTube's oEmbed endpoint: the embed URL itself answers HTTP 200 with an error player for a removed video, so only oEmbed (200 available, 400 nonexistent) can see playability");
  }
  if (!lines.some((l) => l.includes("::error::Featured talk"))) {
    problems.push("the probe reports no Featured talk errors: a deleted or private video would pass silently");
  }
  if (!/asset_probed \+ video_probed/.test(script)) {
    problems.push("the final failure summary does not count the probed featured talks alongside the pages and rendering assets");
  }
  for (const [path, html] of Object.entries(htmlFiles)) {
    const refs = [...html.matchAll(/youtube-nocookie\.com\/embed\/([^"'\s?>]*)/g)].map((m) => m[1]);
    for (const ref of refs) {
      if (!/^[A-Za-z0-9_-]+$/.test(ref)) {
        problems.push(`${path} embeds a youtube-nocookie.com video whose id "${ref}" the probe's derivation cannot extract (ids are [A-Za-z0-9_-]+)`);
      }
    }
  }
  return problems;
}

// The probe can now fail on an unavailable featured talk; the runbook intro
// must say the job probes the talks (not only pages and assets) and its
// triage table must cover the symptom, pointing at the video's owner rather
// than the Pages deploy.
export function runbookVideoProblems(markdown) {
  const problems = [];
  const intro = markdown.split(/^## /m)[0];
  if (!/featured talk|YouTube/i.test(intro)) {
    problems.push("the runbook intro does not say the availability job also probes the homepage's featured YouTube talks");
  }
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /talk/i.test(l) && /unavailable|removed|private/i.test(l))) {
    problems.push("runbooks/availability-failure.md has no triage row for an unavailable featured talk (the probe now fails on it)");
  }
  return problems;
}

// --- HTTPS enforcement (#502) ------------------------------------------------

// Every URL the availability job probes is https, so nothing in the repository
// notices when the Pages "Enforce HTTPS" toggle is off and the insecure origin
// serves the site over plain HTTP to any visitor arriving on the insecure
// scheme — a repo-admin setting GitHub can also leave unset when the
// custom-domain certificate has problems (a failure shape this domain has
// already shown on the www origin). The job must fetch the insecure apex
// origin and require the enforcement redirect: a 301/308 whose Location
// starts with https:// (what Pages answers with enforcement on; with it off
// it answers 200 over plain HTTP). The Location must be read from the
// response headers, not assumed, and the failure must count into the same
// summary so it reaches availability-alert and the runbook unchanged.
export function httpsEnforcementProblems(yaml) {
  const problems = [];
  if (!/^\s{2}availability:\s*$/m.test(yaml)) return ["links.yml has no availability job"];
  const script = availabilityScript(yaml);
  if (!script) return ["availability job has no `run: |` script to check"];
  // Join backslash continuations first (the way probedUrls does): the curl
  // fetch of the insecure origin spans lines in the real workflow, so a
  // per-line rule would never see the command and its URL together.
  const lines = script.replace(/\\\r?\n/g, " ").split("\n");
  if (!lines.some((l) => l.includes("curl") && l.includes("http://hivecommons.dev/"))) {
    problems.push('the probe never fetches the insecure origin (http://hivecommons.dev/): with Pages "Enforce HTTPS" off the site serves plain HTTP and every check stays green (#502)');
  }
  if (!lines.some((l) => l.includes("[[") && l.includes("301") && l.includes("308"))) {
    problems.push("the insecure-origin probe does not require a 301/308 redirect (what Pages answers with enforcement on; with it off it answers 200 over plain HTTP)");
  }
  if (!lines.some((l) => l.includes("[[") && /[Ll]ocation/.test(l) && l.includes("https://"))) {
    problems.push("the insecure-origin probe does not check that the redirect target is an https URL (a redirect to another http URL would pass)");
  }
  // The regex must accept the bracket form: the extraction writes the sed
  // character class literally ("[Ll]ocation:"), and a plain /[Ll]ocation:/
  // never matches it — the "]" sits between the "l" and the "o".
  if (!lines.some((l) => /(sed|grep|awk)/.test(l) && /(\[Ll\]|[Ll])ocation:/.test(l))) {
    problems.push("the insecure-origin probe does not read the redirect target from the response headers (a Location check that never sees the header cannot tell where the redirect points)");
  }
  if (!lines.some((l) => l.includes("::error::") && l.includes("http://hivecommons.dev"))) {
    problems.push("the probe reports no insecure-origin errors: a plain-HTTP 200 or a non-https redirect on http://hivecommons.dev/ would pass silently");
  }
  // The video probe (#510) and the shortcut-destination probe (#487) sit
  // between the assets and the redirect in the summary count, so the rule
  // accepts them in between rather than pinning the two sides' counters
  // adjacent.
  if (!/probed \+ asset_probed \+ (video_probed \+ )?(dest_probed \+ )?redirect_probed/.test(script)) {
    problems.push("the final failure summary does not count the insecure-origin redirect alongside the pages, rendering assets and featured talks");
  }
  return problems;
}

// The probe can now fail on the insecure origin not redirecting to https;
// the runbook intro must say the job probes it, and its triage table must
// cover the enforcement symptom.
export function runbookHttpsProblems(markdown) {
  const problems = [];
  const intro = markdown.split(/^## /m)[0];
  if (!/insecure origin/i.test(intro)) {
    problems.push("the runbook intro does not say the availability job also probes the insecure origin's redirect to https");
  }
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /Enforce HTTPS/i.test(l))) {
    problems.push('runbooks/availability-failure.md has no triage row for the insecure origin not redirecting to https (Pages "Enforce HTTPS" off; the probe now fails on it)');
  }
  return problems;
}

// --- shortcut destinations (#487) ---------------------------------------------

// The refresh target of a redirect page: the URL half of its
// http-equiv="refresh" meta's content, HTML-unescaped the way the workflow's
// derivation and check-links.sh's html_unescape do (&amp; last), or null when
// the page carries no refresh meta or its content has no URL.
export function refreshTarget(html) {
  const meta = /<meta[^>]+http-equiv\s*=\s*["']refresh["'][^>]*>/i.exec(html);
  if (!meta) return null;
  const content = /\bcontent\s*=\s*"([^"]*)"/i.exec(meta[0]);
  if (!content) return null;
  const url = /[Uu][Rr][Ll]\s*=\s*(.*)$/.exec(content[1]);
  if (!url) return null;
  return url[1].trim()
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

// Every committed redirect page's destination: each index.html in the tree
// carrying a meta refresh (the pages make-redirects.sh generates), with its
// target extracted and the shortcuts that point at it aggregated. Returns a
// Map: destination -> "/tv/, /youtube/" (a null key for a redirect page whose
// target could not be parsed), mirroring the derivation the availability job
// runs so the two cannot drift.
export function committedRedirectDestinations(root = ROOT) {
  const dests = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "index.html") {
        const html = readFileSync(full, "utf8");
        if (!isRedirectPage(html)) continue;
        const shortcut = "/" + relative(root, dir) + "/";
        const target = refreshTarget(html);
        const list = dests.get(target);
        dests.set(target, list ? `${list}, ${shortcut}` : shortcut);
      }
    }
  };
  walk(root);
  return dests;
}

// The DEST_STATUS_ALLOW block of the availability script: destination ->
// accepted HTTP statuses. Null when the block is absent.
export function destStatusAllow(script) {
  const block = /declare -A DEST_STATUS_ALLOW=\(\s*([\s\S]*?)^\s*\)/m.exec(script);
  if (!block) return null;
  const entries = new Map();
  for (const m of block[1].matchAll(/\["([^"]+)"\]="([0-9][0-9 ]*)"/g)) {
    entries.set(m[1], m[2].trim().split(/\s+/).filter(Boolean));
  }
  return entries;
}

// The allowlist is a contract, not a suggestion: every committed redirect
// page's destination must have an entry declaring the statuses it
// legitimately answers (so a new shortcut fails here, on its PR, instead of
// being silently skipped by the 6-hourly probe), every entry must name a
// current destination (so a retargeted shortcut cannot leave a stale entry
// behind), and the declared statuses must be distinct 2xx/3xx HTTP codes —
// the "reachable" answers; allowlisting a 4xx or 5xx would allowlist away
// the very outage the probe exists to catch.
export function destAllowlistProblems(script, destinations) {
  const problems = [];
  const allow = destStatusAllow(script);
  if (allow === null) return ["the availability script declares no DEST_STATUS_ALLOW block"];
  for (const [dest, shortcuts] of destinations) {
    if (dest === null) {
      problems.push(`a committed redirect page (${shortcuts}) carries a meta refresh whose target could not be parsed: the probe cannot know what to check`);
      continue;
    }
    if (!allow.has(dest)) {
      problems.push(`shortcut destination ${dest} (from ${shortcuts}) has no DEST_STATUS_ALLOW entry: declare the statuses it legitimately answers, or the probe silently skips it (#487)`);
    }
  }
  const derived = [...destinations.keys()].filter((d) => d !== null);
  for (const [dest, statuses] of allow) {
    if (!derived.includes(dest)) {
      problems.push(`DEST_STATUS_ALLOW entry ${dest} matches no committed redirect page's target: a stale entry hides a retargeted or removed shortcut`);
    }
    if (!statuses.length || statuses.some((s) => !/^[23][0-9]{2}$/.test(s))) {
      problems.push(`DEST_STATUS_ALLOW entry ${dest} declares "${statuses.join(" ")}": entries are space-separated 2xx/3xx HTTP codes`);
    } else if (new Set(statuses).size !== statuses.length) {
      problems.push(`DEST_STATUS_ALLOW entry ${dest} declares a status twice`);
    }
  }
  return problems;
}

// The availability probe stops at the shortcut redirect pages (#487): a
// visitor following a shortcut lands on the page's meta-refresh target — an
// external service none of the page, asset, talk or redirect probes request —
// so an expired Discord invite or a moved Google document kept every
// 6-hourly check green for up to a week. The job must therefore derive every
// committed redirect page's target from the checkout (the same anti-rot
// derivation as the body markers and the asset list), HTML-unescape it (the
// generator escapes & into the page, and the calendar and meeting URLs carry
// query strings), probe each distinct destination, and fail unless it answers
// one of the statuses its DEST_STATUS_ALLOW entry declares — with a
// destination that has no entry failing rather than being silently skipped,
// an empty derivation failing rather than passing vacuously, and the probed
// destinations counted into the job's failure summary. With destinations set
// (the committed tree's), the allowlist is cross-checked against them.
export function destinationProbeProblems(yaml, { destinations = null } = {}) {
  const problems = [];
  if (!/^\s{2}availability:\s*$/m.test(yaml)) return ["links.yml has no availability job"];
  const script = availabilityScript(yaml);
  if (!script) return ["availability job has no `run: |` script to check"];
  if (!/declare -A DEST_STATUS_ALLOW=\(/.test(script)) {
    problems.push("the probe declares no DEST_STATUS_ALLOW per-destination status allowlist: a destination that legitimately answers something other than 200 has nowhere to be documented");
  }
  const lines = script.split("\n");
  // Backslash continuations joined so the multi-line curl over a destination
  // is one line.
  const joined = script.replace(/\\\r?\n/g, " ").split("\n");
  if (!lines.some((l) => l.includes("grep") && l.includes('http-equiv="refresh"'))) {
    problems.push('the probe does not discover the committed redirect pages (grep -rl \'http-equiv="refresh"\'): a hardcoded destination list rots when a shortcut is added, retargeted or removed');
  }
  if (!lines.some((l) => l.includes("sed") && l.includes("&amp;"))) {
    problems.push("the destination derivation does not HTML-unescape the refresh target (make-redirects.sh escapes & into &amp;): the probe would curl a URL that is not the one visitors land on");
  }
  if (!lines.some((l) => l.includes("DEST_STATUS_ALLOW[$dest]-"))) {
    problems.push("the destination probe does not look up its DEST_STATUS_ALLOW entry with a missing-entry default: a new shortcut's destination would be silently skipped or crash the probe");
  }
  if (!lines.some((l) => l.includes("-z") && l.includes('"$allowed"'))) {
    problems.push('the destination probe does not fail a destination with no DEST_STATUS_ALLOW entry ([[ -z "$allowed" ]]): a new shortcut must declare its statuses, not pass unprobed');
  }
  if (!joined.some((l) => l.includes("curl") && l.includes('"$dest"'))) {
    problems.push('the destination probe never curls the derived destinations ("$dest")');
  }
  if (!lines.some((l) => l.includes('" $allowed "') && l.includes("$status"))) {
    problems.push('the destination probe does not compare the answered status against the entry\'s declared statuses (" $allowed " vs *" $status "*): a 404 from an expired invite would pass');
  }
  if (!lines.some((l) => l.includes("::error::Shortcut destination"))) {
    problems.push("the probe reports no shortcut-destination errors: a dead or expired destination would pass silently");
  }
  if (!lines.some((l) => l.includes("${#dest_shortcuts[@]}"))) {
    problems.push("the destination probe has no empty-derivation guard: with no redirect pages found it would pass vacuously");
  }
  if (!/asset_probed \+ video_probed \+ dest_probed/.test(script)) {
    problems.push("the final failure summary does not count the probed shortcut destinations alongside the pages, rendering assets and featured talks");
  }
  if (destinations !== null) {
    problems.push(...destAllowlistProblems(script, destinations));
  }
  return problems;
}

// --- non-apex origin (#496) ---------------------------------------------------

// Every URL the probe loop covers is on the apex origin, and check-links.sh
// normalizes www URLs to the apex, so nothing verified the non-apex origin
// visitors actually type (#496): www.hivecommons.dev resolved to the Pages
// servers while the edge presented the *.github.io certificate, so every www
// visitor got a browser security error before any HTTP response with every
// scheduled check green. The job must therefore also probe the www origin
// directly — outside the `for url in` loop, whose URLs must be apex-origin
// 200 pages — and fail unless it answers over valid TLS with Pages' redirect
// to the apex: curl reports a failed handshake as HTTP 000, which must fail
// the status check (the Location a failed fetch leaves unread cannot pass
// it). The failure must be reported with its own ::error:: line and counted
// into the job's failure summary like any other probe, and the runbook must
// name the www probe and cover the symptom.
export function wwwProbeProblems(yaml) {
  const problems = [];
  if (!/^\s{2}availability:\s*$/m.test(yaml)) return ["links.yml has no availability job"];
  const script = availabilityScript(yaml);
  if (!script) return ["availability job has no `run: |` script to check"];
  // Join backslash continuations first (the way httpsEnforcementProblems
  // does): the curl fetch of the www origin spans lines in the real
  // workflow, so a per-line rule would never see the command and its URL
  // together.
  const lines = script.replace(/\\\r?\n/g, " ").split("\n");
  if (!lines.some((l) => l.includes("curl") && l.includes("https://www.hivecommons.dev/"))) {
    problems.push("the probe never fetches the non-apex origin https://www.hivecommons.dev/: while that origin's certificate is unprovisioned every www visitor gets a browser security error and every scheduled check stays green (#496)");
  }
  if (!lines.some((l) => /www_(status|code)/.test(l) && l.includes("!=") && l.includes("301") && l.includes("308"))) {
    problems.push("the www-origin probe does not require a 301/308 redirect to the apex: a failed TLS handshake (HTTP 000) or a plain 200 on the www origin would pass (#496)");
  }
  if (!lines.some((l) => /www_(location|redirect)/.test(l) && l.includes("!=") && l.includes("https://hivecommons.dev/"))) {
    problems.push("the www-origin probe does not assert the redirect lands on the apex origin https://hivecommons.dev/ (a redirect anywhere else would pass)");
  }
  if (!lines.some((l) => l.includes("::error::") && l.includes("www.hivecommons.dev"))) {
    problems.push("the www-origin probe reports no error of its own: a TLS-failing or non-redirecting www origin would pass silently (#496)");
  }
  if (!lines.some((l) => l.includes("failed=$((failed + 1))") && /www/.test(l))) {
    problems.push("the www-origin probe failure does not count into the job's failure summary (failed=$((failed + 1)))");
  }
  return problems;
}

// The probe can now fail on a shortcut destination answering a status its
// entry does not declare; the runbook intro must say the job probes the
// destinations (not only pages, assets, talks and the insecure origin), and
// its triage table must cover the symptom, pointing at the external service
// rather than this repo's Pages deploy.
export function runbookDestinationProblems(markdown) {
  const problems = [];
  const intro = markdown.split(/^## /m)[0];
  if (!/destination/i.test(intro)) {
    problems.push("the runbook intro does not say the availability job also probes the shortcut redirects' destinations (the external services visitors land on)");
  }
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /destination/i.test(l) && /shortcut|redirect/i.test(l))) {
    problems.push("runbooks/availability-failure.md has no triage row for a failing shortcut destination (the probe now fails on it)");
  }
  return problems;
}

// The probe can now fail on the www origin failing TLS or losing its
// redirect; the runbook intro must say the job probes it, and its triage
// table must cover the unprovisioned-certificate symptom.
export function runbookWwwProblems(markdown) {
  const problems = [];
  const intro = markdown.split(/^## /m)[0];
  if (!/www\.hivecommons\.dev/.test(intro)) {
    problems.push("the runbook intro does not say the availability job also probes the www origin https://www.hivecommons.dev/ (#496)");
  }
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /www/i.test(l) && /TLS|certificate|HTTP 000|redirect/i.test(l))) {
    problems.push("runbooks/availability-failure.md has no triage row for the www origin failing TLS or losing its redirect (the probe now fails on it, #496)");
  }
  return problems;
}

// --- slow origins and masked retries (#518) -----------------------------------

// The probe recorded only each request's final HTTP status (#518): a degraded
// origin that still answered 200 within --max-time passed every 6-hourly
// check green, and --retry 2 silently absorbed up to two transient faults
// per URL, so an intermittent fault left no trace unless it outlasted all
// three attempts. The probe must therefore make both signals visible in the
// Actions log, the only record the runbook triages from:
// - every curl writes out %{time_total} next to the status, and the per-URL
//   log lines print the duration;
// - any page or rendering asset — the probes against this site's own origin —
//   that answers 200 slower than a bounded SLOW_SECONDS threshold fails the
//   run (the oEmbed probe measures YouTube, not this origin, so it prints
//   its duration but is exempt from the threshold);
// - every curl runs with --fail and captures its stderr into $err: a retried
//   attempt — a transport error, or with --fail a retryable HTTP status —
//   leaves its error line there (verified against curl: without --fail a 503
//   that --retry masks prints nothing at all), so a 200 that arrived only
//   after a retry is reported with a ::warning:: instead of passing as a
//   clean first-try success.
export function timingProbeProblems(yaml) {
  const problems = [];
  if (!/^\s{2}availability:\s*$/m.test(yaml)) return ["links.yml has no availability job"];
  const script = availabilityScript(yaml);
  if (!script) return ["availability job has no `run: |` script to check"];
  // Backslash continuations joined so each multi-line curl invocation is one
  // line and the per-invocation rules below see the whole command. The curl
  // filter matches `curl --` (an invocation carrying flags): comment lines
  // and the probe's own log/warning text mention curl by name, and matching
  // them would report echoes as untimed invocations.
  const lines = script.replace(/\\\n/g, "").split("\n");
  const curls = lines.filter((l) => /\bcurl\s+--/.test(l) && !l.trimStart().startsWith("#"));
  if (!curls.length) return ["the availability job runs no curl probes to time"];
  let untimed = false, unfail = false, uncaptured = false;
  for (const c of curls) {
    if (!c.includes("--write-out '%{http_code} %{time_total}'")) untimed = true;
    if (!c.includes("--fail")) unfail = true;
    if (!c.includes('2>"$err"')) uncaptured = true;
  }
  if (untimed) {
    problems.push("a probe curl does not write out '%{http_code} %{time_total}': without the response duration a slow origin passes every scheduled check green (#518)");
  }
  if (unfail) {
    problems.push("a probe curl runs without --fail: a retryable HTTP status is retried by --retry without curl printing an error, so a masked transient leaves no stderr evidence to warn on (#518)");
  }
  if (uncaptured) {
    problems.push('a probe curl does not capture its stderr (2>"$err"): the per-attempt errors of masked retries would be lost with the log they were written to');
  }
  if (!lines.some((l) => l.includes("returned HTTP $status in ${duration}s"))) {
    problems.push("the probe's per-URL log line does not print the response duration (${duration}): the Actions log is the only place the timing signal can live (#518)");
  }
  if (!lines.some((l) => l.includes("(oEmbed 200 in ${duration}s)"))) {
    problems.push("the featured-talk log line does not print the oEmbed response duration (#518)");
  }
  // Unanchored: availabilityScript keeps residual indent on stripped lines
  // (the block capture runs past the run block into the job's later steps),
  // and the only `SLOW_SECONDS=` in the script is the definition — the uses
  // interpolate ${SLOW_SECONDS} without an equals sign.
  const threshold = /SLOW_SECONDS=([0-9]+(?:\.[0-9]+)?)/.exec(script);
  if (!threshold) {
    problems.push("the probe defines no numeric SLOW_SECONDS slow-response threshold: slow-but-alive degradation has nothing to fail it (#518)");
  } else {
    const seconds = Number(threshold[1]);
    if (!(seconds >= 1 && seconds < 30)) {
      problems.push(`SLOW_SECONDS=${threshold[1]} is not a bounded threshold between 1s and the 30s --max-time (#518)`);
    }
  }
  for (const [scope, label] of [["page", "page"], ["asset", "rendering asset"]]) {
    if (!lines.some((l) => l.includes(`::error::Live ${scope} $url`) && l.includes("${duration}s") && l.includes("${SLOW_SECONDS}s"))) {
      problems.push(`the probe does not fail a slow ${label} against the SLOW_SECONDS threshold: a 200 answered in 10-25s passes every scheduled check green (#518)`);
    }
  }
  const warns = lines.filter((l) => l.includes("::warning::"));
  if (!warns.length) {
    problems.push("the probe emits no warning when a 200 arrived only after curl retried past a transient fault: --retry masks up to two per URL and a masked intermittent fault otherwise leaves no trace (#518)");
  } else if (!lines.some((l) => l.includes('[[ -s "$err" ]]'))) {
    problems.push('the retry warning is not guarded by [[ -s "$err" ]]: it must fire exactly when the captured stderr shows curl retried');
  }
  if (!/err="\$\(mktemp\)"/.test(script)) {
    problems.push('the probe does not create the stderr capture file (err="$(mktemp)"): the captured per-attempt errors have nowhere to land');
  }
  return problems;
}

// The probe can now fail on a slow 200 and warn on a retry-masked transient;
// the runbook intro must say the job times its requests and reports masked
// retries, and its triage table must cover the slow-origin symptom.
export function runbookTimingProblems(markdown) {
  const problems = [];
  const intro = markdown.split(/^## /m)[0];
  if (!/threshold|how long|took to answer|duration/i.test(intro)) {
    problems.push("the runbook intro does not say the availability job records how long each request took and fails slow responses (the slow-origin signal #518 added)");
  }
  if (!/retr/i.test(intro)) {
    problems.push("the runbook intro does not say a 200 that arrived only after a retry is reported with a warning (the masked-transient signal #518 added)");
  }
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /slow/i.test(l) && /200/.test(l))) {
    problems.push("runbooks/availability-failure.md has no triage row for a slow-but-200 response (the probe now fails on it)");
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
const GOOD_LIST = [`${SITE_ORIGIN}/`, `${SITE_ORIGIN}/stories/`, `${SITE_ORIGIN}/docs/`, `${SITE_ORIGIN}/llms.txt`, `${SITE_ORIGIN}/sitemap.xml`, `${SITE_ORIGIN}/robots.txt`, `${SITE_ORIGIN}/404.html`];

test("fixture: a list covering the sitemap, 404.html and a redirect passes", () => {
  assert.deepEqual(probeListProblems(GOOD_LIST, { sitemap: FIXTURE_SITEMAP }), []);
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
\`/llms.txt\`, \`/sitemap.xml\`, \`/robots.txt\`, \`/404.html\` and
the project site (/software-factory/) over HTTPS. See the [rollback runbook](release-rollback.md)
and the workflow (\`.github/workflows/links.yml\`).

## Who is affected

Every visitor to \`https://hivecommons.dev/\` and \`/stories/\`; also \`/never-probed/\`.
`;
const GOOD_RUNBOOK_LIST = [...GOOD_LIST, `${SITE_ORIGIN}/software-factory/`];

test("fixture: runbook probe paths are the intro's /-prefixed code spans and bare (/...) parentheticals, deduplicated, up to the first ## heading", () => {
  assert.deepEqual(runbookProbedPaths(GOOD_RUNBOOK), ["/stories/", "/docs/", "/llms.txt", "/sitemap.xml", "/robots.txt", "/404.html", "/software-factory/"]);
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

const BODY_CHECK_YAML = `name: x
jobs:
  availability:
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check live Pages availability
        shell: bash
        run: |
          SOFT_404_RE="$(sed -n 's/^SOFT_404_RE="\\([^"]*\\)".*$/\\1/p' scripts/check-links.sh)"
          expected_title="$(sed -n 's/^.*<title>\\(.*\\)<\\/title>.*/\\1/p' index.html | head -n 1)"
          body="$(mktemp)"
          for url in https://hivecommons.dev/ https://hivecommons.dev/404.html; do
            status=$(curl --silent --show-error --output "$body" \\
              --write-out '%{http_code}' "$url" || true)
            if [[ "$status" != 200 ]]; then
              continue
            fi
            if [[ "$url" != https://hivecommons.dev/404.html ]] && grep -Eq "$SOFT_404_RE" "$body"; then
              continue
            fi
            if [[ "$url" == https://hivecommons.dev/ ]] && ! grep -qF "<title>$expected_title</title>" "$body"; then
              continue
            fi
          done
          exit 1
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

const BODY_CHECKER = 'SOFT_404_RE="Page Not Found"\n';
const BODY_INDEX = "<!doctype html>\n<title>Hive Commons</title>\n";

test("fixture: availabilityScript returns the availability job's run block, preamble first, YAML indent stripped", () => {
  const script = availabilityScript(BODY_CHECK_YAML);
  assert.ok(script, "the fixture has a run: | block");
  assert.match(script, /^SOFT_404_RE=/, "the preamble comes before the loop");
  assert.match(script, /for url in /);
  assert.ok(!/^\s/.test(script), "the YAML indent is stripped from the first line");
  assert.ok(script.split("\n").every((l) => !/^ {10}/.test(l)), "the YAML indent is stripped from every line");
  assert.equal(availabilityScript(BODY_CHECK_YAML.replace("  availability:", "  other:")), null, "no availability job");
  assert.equal(availabilityScript(BODY_CHECK_YAML.replace("run: |", "run: echo hi")), null, "no run: | block");
});

test("fixture: a probe that checks out, keeps the body and derives both markers from the checkout passes", () => {
  assert.deepEqual(bodyCheckProblems(BODY_CHECK_YAML, { checker: BODY_CHECKER, indexHtml: BODY_INDEX }), []);
});

test("fixture: an absent availability job, a run-less job and an empty run block are reported, not crashed on", () => {
  assert.deepEqual(bodyCheckProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n"), ["links.yml has no availability job"]);
  const noRun = BODY_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  const p = bodyCheckProblems(noRun);
  assert.deepEqual(p, ["availability job has no `run: |` script to check"], p.join("\n"));
  const emptyRun = "name: x\njobs:\n  availability:\n    steps:\n      - name: probe\n        run: |\n  links:\n    steps:\n      - run: echo hi\n";
  assert.equal(availabilityScript(emptyRun), null);
  const p2 = bodyCheckProblems(emptyRun);
  assert.deepEqual(p2, [
    "availability job does not check out the repository: the homepage <title> and the soft-404 pattern are read from the committed tree",
    "availability job has no `run: |` script to check",
  ], p2.join("\n"));
});

test("fixture: a missing checkout or a discarded body is reported", () => {
  const noCheckout = BODY_CHECK_YAML.replace(/      - uses: actions\/checkout@[^\n]*\n        with:\n          persist-credentials: false\n/, "");
  const p1 = bodyCheckProblems(noCheckout, { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(p1, ["availability job does not check out the repository: the homepage <title> and the soft-404 pattern are read from the committed tree"], p1.join("\n"));
  const discarded = BODY_CHECK_YAML.replace('--output "$body"', "--output /dev/null");
  const p2 = bodyCheckProblems(discarded, { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(p2, ["the probe discards the response body (--output /dev/null): a wrong-content 200 passes the status check"], p2.join("\n"));
});

test("fixture: a soft-404 pattern that is hardcoded, unapplied, or applied to the 404 page is reported", () => {
  const hardcoded = bodyCheckProblems(BODY_CHECK_YAML.replace(/SOFT_404_RE=.*\n/, 'SOFT_404_RE="Page Not Found"\n'), { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(hardcoded, ["the probe does not derive SOFT_404_RE from scripts/check-links.sh (one definition; a copy hardcoded in the workflow rots)"], hardcoded.join("\n"));
  const unapplied = bodyCheckProblems(BODY_CHECK_YAML.replace('if [[ "$url" != https://hivecommons.dev/404.html ]] && grep -Eq "$SOFT_404_RE" "$body"; then\n', "true\n"), { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(unapplied, ['the probe does not apply SOFT_404_RE to the fetched page body (grep -Eq "$SOFT_404_RE")'], unapplied.join("\n"));
  const unguarded = bodyCheckProblems(BODY_CHECK_YAML.replace('if [[ "$url" != https://hivecommons.dev/404.html ]] && grep -Eq "$SOFT_404_RE" "$body"; then', 'if grep -Eq "$SOFT_404_RE" "$body"; then'), { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(unguarded, ["the soft-404 check must skip /404.html, the one probed page meant to carry not-found wording"], unguarded.join("\n"));
});

test("fixture: a <title> assertion that is missing, underived or unscoped is reported", () => {
  const underived = bodyCheckProblems(BODY_CHECK_YAML.replace(/expected_title=.*\n/, 'expected_title="Hive Commons"\n'), { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(underived, ["the probe does not derive the homepage's expected <title> from the committed index.html"], underived.join("\n"));
  const missing = bodyCheckProblems(BODY_CHECK_YAML.replace('if [[ "$url" == https://hivecommons.dev/ ]] && ! grep -qF "<title>$expected_title</title>" "$body"; then\n', "true\n"), { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(missing, ["the probe does not assert that the homepage body carries the expected <title>"], missing.join("\n"));
  const unscoped = bodyCheckProblems(BODY_CHECK_YAML.replace('if [[ "$url" == https://hivecommons.dev/ ]] && ! grep -qF "<title>$expected_title</title>" "$body"; then', 'if ! grep -qF "<title>$expected_title</title>" "$body"; then'), { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(unscoped, ["the <title> assertion must be scoped to the homepage probe (== https://hivecommons.dev/)"], unscoped.join("\n"));
});

test("fixture: a checker without SOFT_404_RE or an index.html without a <title> is reported", () => {
  const noPattern = bodyCheckProblems(BODY_CHECK_YAML, { checker: "echo hi\n", indexHtml: BODY_INDEX });
  assert.deepEqual(noPattern, ['scripts/check-links.sh no longer defines SOFT_404_RE="..."; the workflow derivation and this rule both need it'], noPattern.join("\n"));
  const noTitle = bodyCheckProblems(BODY_CHECK_YAML, { checker: BODY_CHECKER, indexHtml: "<p>no title</p>\n" });
  assert.deepEqual(noTitle, ["index.html has no <title> for the probe to require on the live homepage"], noTitle.join("\n"));
});

test("fixture: a triage row for a 200 with wrong content passes; prose mentions and missing rows do not", () => {
  const row = "# Runbook\n\n| Symptom | Cause | Action |\n|---|---|---|\n| 200 with wrong content | parked domain | compare the body with the committed page |\n";
  assert.deepEqual(runbookWrongContentProblems(row), []);
  const missing = "runbooks/availability-failure.md has no triage row for a 200 with wrong content (the probe now fails on it)";
  assert.deepEqual(runbookWrongContentProblems("# Runbook\n\n| Symptom | Cause |\n|---|---|\n| 5xx | degradation |\n"), [missing]);
  assert.deepEqual(runbookWrongContentProblems("The probe may report a 200 with wrong content, but only in prose.\n"), [missing]);
});

const ASSET_CHECK_YAML = `name: x
jobs:
  availability:
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check live Pages availability
        shell: bash
        run: |
          SOFT_404_RE="$(sed -n 's/^SOFT_404_RE="\\([^"]*\\)".*$/\\1/p' scripts/check-links.sh)"
          expected_title="$(sed -n 's/^.*<title>\\(.*\\)<\\/title>.*/\\1/p' index.html | head -n 1)"
          stylesheets="$(sed -n 's/^.*<link rel="stylesheet"[^>]*href="\\([^"]*\\)".*$/\\1/p' index.html | tr -d "\\"'" | grep -E '^/[^/]' | sort -u || true)"
          asset_paths="$stylesheets"
          while read -r css; do
            refs="$(sed -n 's/.*url(\\([^)]*\\)).*$/\\1/p' "\${css#/}" | tr -d "\\"'" | grep -E '^/[^/]' || true)"
            asset_paths="$asset_paths $refs"
          done <<< "$stylesheets"
          body="$(mktemp)"
          for url in https://hivecommons.dev/ https://hivecommons.dev/404.html; do
            status=$(curl --silent --show-error --output "$body" --write-out '%{http_code}' "$url" || true)
          done
          asset_probed=0
          for path in $asset_paths; do
            status=$(curl --silent --show-error --output "$body" --write-out '%{http_code}' "$url" || true)
            asset_probed=$((asset_probed + 1))
            if [[ "$status" != 200 ]]; then
              echo "::error::Live asset $url returned HTTP $status (expected 200)"
              failed=$((failed + 1))
              continue
            fi
            if [[ ! -s "$body" ]]; then
              echo "::error::Live asset $url returned HTTP 200 with an empty body"
              failed=$((failed + 1))
              continue
            fi
            if [[ "$path" == *.css ]] && grep -Eq "$SOFT_404_RE" "$body"; then
              echo "::error::Live asset $url returned HTTP 200 with an error-page body (soft 404)"
              failed=$((failed + 1))
              continue
            fi
          done
          echo "::error::$failed of $((probed + asset_probed)) probed pages and rendering assets"
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

const ASSET_INDEX = `<!doctype html>
<html>
<head>
  <title>Hive Commons</title>
  <link rel="stylesheet" href="/style.css">
</head>
</html>
`;

const ASSET_CSS = `@font-face {
  src: url(/assets/fonts/a.woff2) format('woff2');
}
b { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"); }
c { background: url("/assets/img/b.png"); }
`;

test("fixture: indexStylesheetHrefs keeps same-origin stylesheet hrefs in either attribute order and drops the rest", () => {
  assert.deepEqual(indexStylesheetHrefs(ASSET_INDEX), ["/style.css"]);
  assert.deepEqual(indexStylesheetHrefs('<link href="/a.css" rel="stylesheet">'), ["/a.css"]);
  assert.deepEqual(indexStylesheetHrefs('<link rel="stylesheet" href="https://cdn.example/x.css">'), []);
  assert.deepEqual(indexStylesheetHrefs('<link rel="stylesheet" href="rel.css">'), []);
  assert.deepEqual(indexStylesheetHrefs('<link rel="icon" href="/favicon.ico">'), []);
});

test("fixture: stylesheetUrlPaths keeps same-origin url() refs and drops data: URIs in every quoting shape", () => {
  assert.deepEqual(stylesheetUrlPaths(ASSET_CSS), ["/assets/fonts/a.woff2", "/assets/img/b.png"]);
  assert.deepEqual(stylesheetUrlPaths("a { background: url(data:image/gif;base64,AAA) }"), []);
  assert.deepEqual(stylesheetUrlPaths('a { background: url("data:image/gif;base64,AAA") }'), []);
  assert.deepEqual(stylesheetUrlPaths("a { src: url('rel.woff2') }"), []);
});

test("fixture: a probe that derives stylesheets, font refs and asset checks from the checkout passes", () => {
  assert.deepEqual(assetProbeProblems(ASSET_CHECK_YAML, { indexHtml: ASSET_INDEX, cssFiles: { "/style.css": ASSET_CSS } }), []);
});

test("fixture: a hardcoded asset list, a missing derivation or a missing same-origin filter is reported", () => {
  const hardcoded = ASSET_CHECK_YAML.replace(
    /          stylesheets=".*\n          asset_paths=".*\n          while read -r css; do\n            refs=".*\n            asset_paths=".*\n          done <<< "\$stylesheets"\n/,
    "          asset_paths=\"/style.css\"\n",
  );
  const pHard = assetProbeProblems(hardcoded, { indexHtml: ASSET_INDEX, cssFiles: { "/style.css": ASSET_CSS } });
  assert.ok(pHard.some((x) => x.includes("does not derive the homepage's stylesheet hrefs")), pHard.join("\n"));
  assert.ok(pHard.some((x) => x.includes("does not derive the url() references")), pHard.join("\n"));
  const noFonts = assetProbeProblems(ASSET_CHECK_YAML.replace(/            refs=".*\n/, ""), { indexHtml: ASSET_INDEX, cssFiles: { "/style.css": ASSET_CSS } });
  assert.ok(noFonts.some((x) => x.includes("does not derive the url() references")), noFonts.join("\n"));
  const noFilter = assetProbeProblems(ASSET_CHECK_YAML.split("| grep -E '^/[^/]'").join(""), { indexHtml: ASSET_INDEX, cssFiles: { "/style.css": ASSET_CSS } });
  assert.ok(noFilter.some((x) => x.includes("same-origin root-relative paths")), noFilter.join("\n"));
});

test("fixture: an asset probe whose checks or failure count go missing is reported", () => {
  const silent = assetProbeProblems(
    ASSET_CHECK_YAML.split("\n").filter((l) => !l.includes("::error::Live asset")).join("\n"),
    { indexHtml: ASSET_INDEX, cssFiles: { "/style.css": ASSET_CSS } },
  );
  assert.ok(silent.some((x) => x.includes("reports no Live asset errors")), silent.join("\n"));
  const noEmpty = assetProbeProblems(ASSET_CHECK_YAML.replace('if [[ ! -s "$body" ]]; then', "if false; then"), { indexHtml: ASSET_INDEX, cssFiles: { "/style.css": ASSET_CSS } });
  assert.ok(noEmpty.some((x) => x.includes("empty body")), noEmpty.join("\n"));
  const noCssCheck = assetProbeProblems(ASSET_CHECK_YAML.replace('if [[ "$path" == *.css ]] && grep -Eq "$SOFT_404_RE" "$body"; then', "if false; then"), { indexHtml: ASSET_INDEX, cssFiles: { "/style.css": ASSET_CSS } });
  assert.ok(noCssCheck.some((x) => x.includes("SOFT_404_RE to stylesheets")), noCssCheck.join("\n"));
  const noSummary = assetProbeProblems(ASSET_CHECK_YAML.replace("$((probed + asset_probed)) probed pages and rendering assets", "$probed probed pages"), { indexHtml: ASSET_INDEX, cssFiles: { "/style.css": ASSET_CSS } });
  assert.ok(noSummary.some((x) => x.includes("does not count the probed rendering assets")), noSummary.join("\n"));
});

test("fixture: an index.html without a same-origin stylesheet is reported", () => {
  const p = assetProbeProblems(ASSET_CHECK_YAML, { indexHtml: "<!doctype html><title>x</title>\n", cssFiles: {} });
  assert.deepEqual(p, ['index.html declares no same-origin <link rel="stylesheet"> href for the probe to fetch'], p.join("\n"));
});

test("fixture: with a root, a stylesheet href or url() ref that resolves to no committed file is reported", () => {
  // The fixture paths name files ROOT deliberately does not commit, so the
  // resolution runs for real without the fixture writing anything.
  const indexHtml = '<!doctype html><title>x</title><link rel="stylesheet" href="/nope.css">\n';
  const p1 = assetProbeProblems(ASSET_CHECK_YAML, { indexHtml, cssFiles: {}, root: ROOT });
  assert.deepEqual(p1, ["/nope.css (a stylesheet index.html links) is not a committed file"], p1.join("\n"));
  const p2 = assetProbeProblems(ASSET_CHECK_YAML, { indexHtml: ASSET_INDEX, cssFiles: { "/style.css": ASSET_CSS }, root: ROOT });
  assert.deepEqual(p2, [
    "/assets/fonts/a.woff2 (referenced by /style.css) is not a committed file",
    "/assets/img/b.png (referenced by /style.css) is not a committed file",
  ], p2.join("\n"));
});

test("fixture: an absent availability job or run block is reported, not crashed on", () => {
  assert.deepEqual(assetProbeProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n"), ["links.yml has no availability job"]);
  const noRun = ASSET_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  assert.deepEqual(assetProbeProblems(noRun), ["availability job has no `run: |` script to check"]);
});

const ASSET_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage over HTTPS and fails unless it returns
HTTP 200 with the site's bytes. It also fetches the homepage's rendering
assets (the stylesheet the committed \`index.html\` links and the self-hosted
fonts that stylesheet references), failing unless each returns HTTP 200 with
a non-empty body.

## Likely causes and fixes

| Symptom | Cause | Action |
|---|---|---|
| 5xx | degradation | wait |
| A rendering asset returns 404, an empty body or wrong content | the deploy dropped it | compare the served bytes with the committed file |
`;

test("fixture: a runbook that mentions asset probing in the intro and covers the symptom passes", () => {
  assert.deepEqual(runbookAssetProblems(ASSET_RUNBOOK), []);
  const noIntro = runbookAssetProblems(ASSET_RUNBOOK.replace(/ It also fetches[\s\S]*?\n\n## /, "\n\n## "));
  assert.deepEqual(noIntro, ["the runbook intro does not say the availability job also probes the homepage's rendering assets (its stylesheet and fonts)"], noIntro.join("\n"));
  const noRow = runbookAssetProblems(ASSET_RUNBOOK.replace("| A rendering asset returns 404, an empty body or wrong content | the deploy dropped it | compare the served bytes with the committed file |\n", ""));
  assert.deepEqual(noRow, ["runbooks/availability-failure.md has no triage row for a 404'd, empty or wrong-content rendering asset (the probe now fails on it)"], noRow.join("\n"));
});

const VIDEO_CHECK_YAML = `name: x
jobs:
  availability:
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check live Pages availability
        shell: bash
        run: |
          video_probed=0
          while IFS= read -r video_id; do
            [[ -n "$video_id" ]] || continue
            oembed_url="https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D\${video_id}&format=json"
            status=$(curl --silent --show-error --output "$body" --write-out '%{http_code}' "$oembed_url" || true)
            video_probed=$((video_probed + 1))
            if [[ "$status" != 200 ]]; then
              echo "::error::Featured talk unavailable: YouTube video $video_id (oEmbed returned HTTP $status, expected 200)"
              failed=$((failed + 1))
              continue
            fi
          done < <(grep -rhoE 'youtube-nocookie\\.com/embed/[A-Za-z0-9_-]+' \\
            --include='*.html' --exclude-dir=.git . | sed -E 's#.*/embed/##' | sort -u)
          echo "$failed of $((probed + asset_probed + video_probed)) probed pages, rendering assets and featured talks"
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

const VIDEO_INDEX = `<!doctype html>
<html>
<head>
  <title>Hive Commons</title>
</head>
<body>
  <iframe src="https://www.youtube-nocookie.com/embed/bUhCBYi4dys?start=369"></iframe>
  <iframe src="https://www.youtube-nocookie.com/embed/TidpxLvNwFU"></iframe>
</body>
</html>
`;

test("fixture: embeddedVideoIds keeps every embed's id, query-stripped and deduplicated, in order", () => {
  assert.deepEqual(embeddedVideoIds(VIDEO_INDEX), ["bUhCBYi4dys", "TidpxLvNwFU"]);
  assert.deepEqual(embeddedVideoIds('<iframe src="https://www.youtube-nocookie.com/embed/x2?start=1"></iframe><a href="https://www.youtube-nocookie.com/embed/x2">also the talk</a>'), ["x2"]);
  assert.deepEqual(embeddedVideoIds("<p>no talks here</p>\n"), []);
});

test("fixture: a probe that derives the ids from the tree and asks oEmbed passes", () => {
  assert.deepEqual(videoProbeProblems(VIDEO_CHECK_YAML, { htmlFiles: { "index.html": VIDEO_INDEX } }), []);
});

test("fixture: a hardcoded id list or a dropped derivation is reported", () => {
  const hardcoded = VIDEO_CHECK_YAML.replace(/done < <\(grep[^)]*\)/, "done < <(printf '%s\\n' bUhCBYi4dys)");
  const pHard = videoProbeProblems(hardcoded, { htmlFiles: { "index.html": VIDEO_INDEX } });
  assert.deepEqual(pHard, ["the probe does not derive the embedded YouTube video ids from the committed tree (a hardcoded id list rots when a talk is added, moved or replaced)"], pHard.join("\n"));
});

test("fixture: a probe that asks the embed URL instead of oEmbed is reported", () => {
  const embedInstead = videoProbeProblems(
    VIDEO_CHECK_YAML.replace("https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D", "https://www.youtube-nocookie.com/embed/"),
    { htmlFiles: { "index.html": VIDEO_INDEX } },
  );
  assert.deepEqual(embedInstead, ["the probe does not ask YouTube's oEmbed endpoint: the embed URL itself answers HTTP 200 with an error player for a removed video, so only oEmbed (200 available, 400 nonexistent) can see playability"], embedInstead.join("\n"));
});

test("fixture: a silent probe or a failure summary that drops the talks is reported", () => {
  const silent = videoProbeProblems(
    VIDEO_CHECK_YAML.split("\n").filter((l) => !l.includes("::error::Featured talk")).join("\n"),
    { htmlFiles: { "index.html": VIDEO_INDEX } },
  );
  assert.deepEqual(silent, ["the probe reports no Featured talk errors: a deleted or private video would pass silently"], silent.join("\n"));
  const noSummary = videoProbeProblems(
    VIDEO_CHECK_YAML.replace("asset_probed + video_probed", "asset_probed"),
    { htmlFiles: { "index.html": VIDEO_INDEX } },
  );
  assert.deepEqual(noSummary, ["the final failure summary does not count the probed featured talks alongside the pages and rendering assets"], noSummary.join("\n"));
});

test("fixture: an embed whose id the derivation cannot extract is reported", () => {
  const badId = videoProbeProblems(VIDEO_CHECK_YAML, {
    htmlFiles: { "index.html": '<iframe src="https://www.youtube-nocookie.com/embed/"></iframe>\n' },
  });
  assert.deepEqual(badId, ['index.html embeds a youtube-nocookie.com video whose id "" the probe\'s derivation cannot extract (ids are [A-Za-z0-9_-]+)'], badId.join("\n"));
  const oddId = videoProbeProblems(VIDEO_CHECK_YAML, {
    htmlFiles: { "index.html": '<iframe src="https://www.youtube-nocookie.com/embed/not%20an%20id"></iframe>\n' },
  });
  assert.deepEqual(oddId, ['index.html embeds a youtube-nocookie.com video whose id "not%20an%20id" the probe\'s derivation cannot extract (ids are [A-Za-z0-9_-]+)'], oddId.join("\n"));
});

test("fixture: an absent availability job or run block is reported, not crashed on", () => {
  assert.deepEqual(videoProbeProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n", { htmlFiles: {} }), ["links.yml has no availability job"]);
  const noRun = VIDEO_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  assert.deepEqual(videoProbeProblems(noRun), ["availability job has no `run: |` script to check"]);
});

const VIDEO_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage over HTTPS and fails unless it returns
HTTP 200 with the site's bytes. It also asks YouTube's oEmbed endpoint about
every featured talk the committed pages embed, because the embed endpoint
answers HTTP 200 with an error player for a removed video.

## Likely causes and fixes

| Symptom | Cause | Action |
|---|---|---|
| 5xx | degradation | wait |
| A featured talk is unavailable (oEmbed non-200) | the video was removed or made private on YouTube | contact the video's owner, not the Pages deploy |
`;

test("fixture: a runbook that mentions the talk probe in the intro and covers the symptom passes", () => {
  assert.deepEqual(runbookVideoProblems(VIDEO_RUNBOOK), []);
  const noIntro = runbookVideoProblems(VIDEO_RUNBOOK.replace(/ It also asks[\s\S]*?removed video\./, ""));
  assert.deepEqual(noIntro, ["the runbook intro does not say the availability job also probes the homepage's featured YouTube talks"], noIntro.join("\n"));
  const noRow = runbookVideoProblems(VIDEO_RUNBOOK.replace("| A featured talk is unavailable (oEmbed non-200) | the video was removed or made private on YouTube | contact the video's owner, not the Pages deploy |\n", ""));
  assert.deepEqual(noRow, ["runbooks/availability-failure.md has no triage row for an unavailable featured talk (the probe now fails on it)"], noRow.join("\n"));
});

// --- HTTPS enforcement fixtures (#502) ---------------------------------------

const HTTPS_CHECK_YAML = `name: x
jobs:
  availability:
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check live Pages availability
        shell: bash
        run: |
          body="$(mktemp)"
          probed=0
          for url in https://hivecommons.dev/ https://hivecommons.dev/404.html; do
            status=$(curl --silent --show-error --output "$body" --write-out '%{http_code}' "$url" || true)
            probed=$((probed + 1))
          done
          asset_probed=0
          redirect_probed=0
          insecure_status=$(curl --silent --show-error --head --output "$body" --write-out '%{http_code}' http://hivecommons.dev/ || true)
          insecure_location="$(sed -n 's/^[Ll]ocation:[[:space:]]*//p' "$body" | tail -n 1 | tr -d '\\r')"
          redirect_probed=$((redirect_probed + 1))
          if [[ "$insecure_status" != 301 && "$insecure_status" != 308 ]]; then
            echo "::error::http://hivecommons.dev/ returned HTTP $insecure_status (expected 301/308 to https)"
            failed=$((failed + 1))
          elif [[ "$insecure_location" != https://* ]]; then
            echo "::error::http://hivecommons.dev/ does not redirect to an https URL"
            failed=$((failed + 1))
          fi
          echo "$((probed + asset_probed + redirect_probed)) probed"
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

test("fixture: a probe that fetches the insecure origin, requires the 301/308 to https and counts it passes", () => {
  assert.deepEqual(httpsEnforcementProblems(HTTPS_CHECK_YAML), []);
});

test("fixture: a missing insecure-origin fetch, redirect-status check, Location check, header read, error report or summary count is reported", () => {
  const noFetch = httpsEnforcementProblems(HTTPS_CHECK_YAML.replace("http://hivecommons.dev/ || true)", "https://hivecommons.dev/ || true)"));
  assert.deepEqual(noFetch, ['the probe never fetches the insecure origin (http://hivecommons.dev/): with Pages "Enforce HTTPS" off the site serves plain HTTP and every check stays green (#502)'], noFetch.join("\n"));
  const noStatus = httpsEnforcementProblems(HTTPS_CHECK_YAML.replace('if [[ "$insecure_status" != 301 && "$insecure_status" != 308 ]]; then', 'if [[ "$insecure_status" != 302 ]]; then'));
  assert.deepEqual(noStatus, ["the insecure-origin probe does not require a 301/308 redirect (what Pages answers with enforcement on; with it off it answers 200 over plain HTTP)"], noStatus.join("\n"));
  const noLocation = httpsEnforcementProblems(HTTPS_CHECK_YAML.replace('elif [[ "$insecure_location" != https://* ]]; then', 'elif [[ -z "$insecure_location" ]]; then'));
  assert.deepEqual(noLocation, ["the insecure-origin probe does not check that the redirect target is an https URL (a redirect to another http URL would pass)"], noLocation.join("\n"));
  const noHeader = httpsEnforcementProblems(HTTPS_CHECK_YAML.replace('insecure_location="$(sed -n \'s/^[Ll]ocation:[[:space:]]*//p\' "$body" | tail -n 1 | tr -d \'\\r\')"', 'insecure_location="https://hivecommons.dev/"'));
  assert.deepEqual(noHeader, ["the insecure-origin probe does not read the redirect target from the response headers (a Location check that never sees the header cannot tell where the redirect points)"], noHeader.join("\n"));
  const silent = httpsEnforcementProblems(HTTPS_CHECK_YAML.split("\n").filter((l) => !l.includes("::error::")).join("\n"));
  assert.deepEqual(silent, ["the probe reports no insecure-origin errors: a plain-HTTP 200 or a non-https redirect on http://hivecommons.dev/ would pass silently"], silent.join("\n"));
  const noSummary = httpsEnforcementProblems(HTTPS_CHECK_YAML.replace("probed + asset_probed + redirect_probed", "probed + asset_probed"));
  assert.deepEqual(noSummary, ["the final failure summary does not count the insecure-origin redirect alongside the pages, rendering assets and featured talks"], noSummary.join("\n"));
});

test("fixture: an absent availability job or run block is reported, not crashed on", () => {
  assert.deepEqual(httpsEnforcementProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n"), ["links.yml has no availability job"]);
  const noRun = HTTPS_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  assert.deepEqual(httpsEnforcementProblems(noRun), ["availability job has no `run: |` script to check"]);
});

const HTTPS_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage over HTTPS and also fetches the insecure origin,
requiring its 301/308 redirect to the https site.

## Likely causes and fixes

| Symptom | Cause | Action |
|---|---|---|
| 5xx | degradation | wait |
| The insecure origin does not redirect to https | Pages "Enforce HTTPS" is off | turn it on in Settings → Pages |
`;

test("fixture: a runbook that mentions the insecure-origin probe in the intro and covers the symptom passes", () => {
  assert.deepEqual(runbookHttpsProblems(HTTPS_RUNBOOK), []);
  const noIntro = runbookHttpsProblems(HTTPS_RUNBOOK.replace(/ and also fetches[\s\S]*?\n\n## /, "\n\n## "));
  assert.deepEqual(noIntro, ["the runbook intro does not say the availability job also probes the insecure origin's redirect to https"], noIntro.join("\n"));
  const noRow = runbookHttpsProblems(HTTPS_RUNBOOK.replace('| The insecure origin does not redirect to https | Pages "Enforce HTTPS" is off | turn it on in Settings → Pages |\n', ""));
  assert.deepEqual(noRow, ['runbooks/availability-failure.md has no triage row for the insecure origin not redirecting to https (Pages "Enforce HTTPS" off; the probe now fails on it)'], noRow.join("\n"));
});

// --- non-apex origin fixtures (#496) ------------------------------------------

const WWW_CHECK_YAML = `name: x
jobs:
  availability:
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check live Pages availability
        shell: bash
        run: |
          body="$(mktemp)"
          probed=0
          for url in https://hivecommons.dev/ https://hivecommons.dev/404.html; do
            status=$(curl --silent --show-error --output "$body" --write-out '%{http_code}' "$url" || true)
            probed=$((probed + 1))
          done
          redirect_probed=0
          www_status=$(curl --silent --show-error --fail --head --output "$body" --write-out '%{http_code}' https://www.hivecommons.dev/ || true)
          www_location="$(sed -n 's/^[Ll]ocation:[[:space:]]*//p' "$body" | tail -n 1 | tr -d '\\r')"
          redirect_probed=$((redirect_probed + 1))
          if [[ "$www_status" != 301 && "$www_status" != 308 ]]; then
            echo "::error::Live www origin https://www.hivecommons.dev/ returned HTTP $www_status"
            failed=$((failed + 1)) # www origin: counted with the redirect probes
          elif [[ "$www_location" != "https://hivecommons.dev/" ]]; then
            echo "::error::Live www origin https://www.hivecommons.dev/ does not redirect to the apex"
            failed=$((failed + 1)) # www origin: counted with the redirect probes
          fi
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

test("fixture: a www-origin probe requiring the redirect to the apex, reporting its own error and counting the failure passes", () => {
  assert.deepEqual(wwwProbeProblems(WWW_CHECK_YAML), []);
});

test("fixture: a missing www fetch, redirect-status check, apex assertion, error report or failure count is reported", () => {
  const noFetch = wwwProbeProblems(WWW_CHECK_YAML.replace("https://www.hivecommons.dev/ || true)", "https://hivecommons.dev/ || true)"));
  assert.deepEqual(noFetch, ["the probe never fetches the non-apex origin https://www.hivecommons.dev/: while that origin's certificate is unprovisioned every www visitor gets a browser security error and every scheduled check stays green (#496)"], noFetch.join("\n"));
  const noStatus = wwwProbeProblems(WWW_CHECK_YAML.replace('if [[ "$www_status" != 301 && "$www_status" != 308 ]]; then', 'if [[ "$www_status" != 302 ]]; then'));
  assert.deepEqual(noStatus, ["the www-origin probe does not require a 301/308 redirect to the apex: a failed TLS handshake (HTTP 000) or a plain 200 on the www origin would pass (#496)"], noStatus.join("\n"));
  const noApex = wwwProbeProblems(WWW_CHECK_YAML.replace('elif [[ "$www_location" != "https://hivecommons.dev/" ]]; then', 'elif [[ -z "$www_location" ]]; then'));
  assert.deepEqual(noApex, ["the www-origin probe does not assert the redirect lands on the apex origin https://hivecommons.dev/ (a redirect anywhere else would pass)"], noApex.join("\n"));
  const silent = wwwProbeProblems(WWW_CHECK_YAML.split("\n").filter((l) => !l.includes("::error::")).join("\n"));
  assert.deepEqual(silent, ["the www-origin probe reports no error of its own: a TLS-failing or non-redirecting www origin would pass silently (#496)"], silent.join("\n"));
  const uncounted = wwwProbeProblems(WWW_CHECK_YAML.split("\n").map((l) => l.replace(/failed=\$\(\(failed \+ 1\)\) # www origin: counted with the redirect probes/, "true")).join("\n"));
  assert.deepEqual(uncounted, ["the www-origin probe failure does not count into the job's failure summary (failed=$((failed + 1)))"], uncounted.join("\n"));
});

test("fixture: an absent availability job or run block is reported, not crashed on", () => {
  assert.deepEqual(wwwProbeProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n"), ["links.yml has no availability job"]);
  const noRun = WWW_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  assert.deepEqual(wwwProbeProblems(noRun), ["availability job has no `run: |` script to check"]);
});

const WWW_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage over HTTPS and also probes the non-apex www
origin (https://www.hivecommons.dev/), requiring its redirect to the apex over
valid TLS.

## Likely causes and fixes

| Symptom | Cause | Action |
|---|---|---|
| 5xx | degradation | wait |
| The www origin returns HTTP 000 (a failed TLS handshake) or no longer redirects to the apex | the certificate for the www host is not provisioned | re-save the custom domain |
`;

test("fixture: a runbook naming the www probe in the intro and covering the symptom passes", () => {
  assert.deepEqual(runbookWwwProblems(WWW_RUNBOOK), []);
  const noIntro = runbookWwwProblems(WWW_RUNBOOK.replace(/ and also probes the non-apex www\norigin \(https:\/\/www\.hivecommons\.dev\/\), requiring its redirect to the apex over\nvalid TLS\./, ""));
  assert.deepEqual(noIntro, ["the runbook intro does not say the availability job also probes the www origin https://www.hivecommons.dev/ (#496)"], noIntro.join("\n"));
  const noRow = runbookWwwProblems(WWW_RUNBOOK.replace("| The www origin returns HTTP 000 (a failed TLS handshake) or no longer redirects to the apex | the certificate for the www host is not provisioned | re-save the custom domain |\n", ""));
  assert.deepEqual(noRow, ["runbooks/availability-failure.md has no triage row for the www origin failing TLS or losing its redirect (the probe now fails on it, #496)"], noRow.join("\n"));
});

const TIMING_CHECK_YAML = `name: x
jobs:
  availability:
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check live Pages availability
        shell: bash
        run: |
          SLOW_SECONDS=10
          body="$(mktemp)"
          err="$(mktemp)"
          trap 'rm -f "$body" "$err"' EXIT
          probed=0
          failed=0
          for url in https://hivecommons.dev/ https://hivecommons.dev/404.html; do
            status_time=$(curl --silent --show-error --fail --output "$body" \\
              --write-out '%{http_code} %{time_total}' --connect-timeout 10 --max-time 30 \\
              --retry 2 --retry-delay 5 "$url" 2>"$err" || true)
            status="\${status_time%% *}"
            duration="\${status_time#* }"
            probed=$((probed + 1))
            if [[ "$status" != 200 ]]; then
              echo "::error::Live page $url returned HTTP $status (expected 200)"
              if [[ -s "$err" ]]; then
                sed 's/^/  /' "$err"
              fi
              failed=$((failed + 1))
              continue
            fi
            seconds="\${duration%%.*}"
            if (( seconds >= SLOW_SECONDS )); then
              echo "::error::Live page $url answered HTTP $status in \${duration}s, over the \${SLOW_SECONDS}s slow-origin threshold"
              failed=$((failed + 1))
              continue
            fi
            if [[ -s "$err" ]]; then
              echo "::warning::$url answered HTTP 200 only after curl retried past a transient fault"
              sed 's/^/  /' "$err"
            fi
            echo "$url returned HTTP $status in \${duration}s"
          done
          asset_probed=0
          for path in /style.css; do
            url="https://hivecommons.dev$path"
            status_time=$(curl --silent --show-error --fail --output "$body" \\
              --write-out '%{http_code} %{time_total}' --connect-timeout 10 --max-time 30 \\
              --retry 2 --retry-delay 5 "$url" 2>"$err" || true)
            status="\${status_time%% *}"
            duration="\${status_time#* }"
            asset_probed=$((asset_probed + 1))
            if [[ "$status" != 200 ]]; then
              echo "::error::Live asset $url returned HTTP $status (expected 200)"
              failed=$((failed + 1))
              continue
            fi
            seconds="\${duration%%.*}"
            if (( seconds >= SLOW_SECONDS )); then
              echo "::error::Live asset $url answered HTTP $status in \${duration}s, over the \${SLOW_SECONDS}s slow-origin threshold"
              failed=$((failed + 1))
              continue
            fi
            echo "$url returned HTTP $status in \${duration}s"
          done
          video_probed=0
          while IFS= read -r video_id; do
            [[ -n "$video_id" ]] || continue
            oembed_url="https://www.youtube.com/oembed?url=x"
            status_time=$(curl --silent --show-error --fail --output "$body" \\
              --write-out '%{http_code} %{time_total}' --connect-timeout 10 --max-time 30 \\
              --retry 2 --retry-delay 5 "$oembed_url" 2>"$err" || true)
            status="\${status_time%% *}"
            duration="\${status_time#* }"
            video_probed=$((video_probed + 1))
            if [[ "$status" != 200 ]]; then
              echo "::error::Featured talk unavailable: YouTube video $video_id (oEmbed returned HTTP $status, expected 200)"
              failed=$((failed + 1))
              continue
            fi
            echo "YouTube video $video_id is available (oEmbed 200 in \${duration}s)"
          done < <(printf '%s\\n' abc)
          echo "$failed of $((probed + asset_probed + video_probed)) probed"
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

test("fixture: a probe that times every request, thresholds slow origins and unmasks retries passes", () => {
  assert.deepEqual(timingProbeProblems(TIMING_CHECK_YAML), []);
});

test("fixture: an absent availability job, run block or curl is reported, not crashed on", () => {
  assert.deepEqual(timingProbeProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n"), ["links.yml has no availability job"]);
  const noRun = TIMING_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  assert.deepEqual(timingProbeProblems(noRun), ["availability job has no `run: |` script to check"]);
  const noCurl = "name: x\njobs:\n  availability:\n    steps:\n      - name: probe\n        run: |\n          echo hi\n  links:\n    steps:\n      - run: echo hi\n";
  assert.deepEqual(timingProbeProblems(noCurl), ["the availability job runs no curl probes to time"]);
});

test("fixture: an untimed, --fail-less or stderr-uncaptured curl is reported", () => {
  const untimed = timingProbeProblems(TIMING_CHECK_YAML.replace("--write-out '%{http_code} %{time_total}'", "--write-out '%{http_code}'"));
  assert.deepEqual(untimed, ["a probe curl does not write out '%{http_code} %{time_total}': without the response duration a slow origin passes every scheduled check green (#518)"], untimed.join("\n"));
  const unfailed = timingProbeProblems(TIMING_CHECK_YAML.replace(" --fail", " "));
  assert.deepEqual(unfailed, ["a probe curl runs without --fail: a retryable HTTP status is retried by --retry without curl printing an error, so a masked transient leaves no stderr evidence to warn on (#518)"], unfailed.join("\n"));
  const uncaptured = timingProbeProblems(TIMING_CHECK_YAML.replace('2>"$err"', '2>/dev/null'));
  assert.deepEqual(uncaptured, ['a probe curl does not capture its stderr (2>"$err"): the per-attempt errors of masked retries would be lost with the log they were written to'], uncaptured.join("\n"));
});

test("fixture: a log line, an oEmbed log line or the stderr capture file going missing is reported", () => {
  const unprinted = timingProbeProblems(
    TIMING_CHECK_YAML.split("\n").filter((l) => !l.includes("returned HTTP $status in ${duration}s")).join("\n"),
  );
  assert.deepEqual(unprinted, ["the probe's per-URL log line does not print the response duration (${duration}): the Actions log is the only place the timing signal can live (#518)"], unprinted.join("\n"));
  const untimedTalk = timingProbeProblems(TIMING_CHECK_YAML.replace("(oEmbed 200 in ${duration}s)", "(oEmbed 200)"));
  assert.deepEqual(untimedTalk, ["the featured-talk log line does not print the oEmbed response duration (#518)"], untimedTalk.join("\n"));
  const noCaptureFile = timingProbeProblems(TIMING_CHECK_YAML.replace('err="$(mktemp)"', 'err="/dev/null"'));
  assert.deepEqual(noCaptureFile, ['the probe does not create the stderr capture file (err="$(mktemp)"): the captured per-attempt errors have nowhere to land'], noCaptureFile.join("\n"));
});

test("fixture: a missing, unbounded or unapplied SLOW_SECONDS threshold is reported", () => {
  const none = timingProbeProblems(TIMING_CHECK_YAML.replace("SLOW_SECONDS=10\n", ""));
  assert.deepEqual(none, ["the probe defines no numeric SLOW_SECONDS slow-response threshold: slow-but-alive degradation has nothing to fail it (#518)"], none.join("\n"));
  const huge = timingProbeProblems(TIMING_CHECK_YAML.replace("SLOW_SECONDS=10", "SLOW_SECONDS=45"));
  assert.deepEqual(huge, ["SLOW_SECONDS=45 is not a bounded threshold between 1s and the 30s --max-time (#518)"], huge.join("\n"));
  const unappliedPage = timingProbeProblems(
    TIMING_CHECK_YAML.split("\n").filter((l) => !l.includes("::error::Live page $url answered")).join("\n"),
  );
  assert.deepEqual(unappliedPage, ["the probe does not fail a slow page against the SLOW_SECONDS threshold: a 200 answered in 10-25s passes every scheduled check green (#518)"], unappliedPage.join("\n"));
  const unappliedAsset = timingProbeProblems(
    TIMING_CHECK_YAML.split("\n").filter((l) => !l.includes("::error::Live asset $url answered")).join("\n"),
  );
  assert.deepEqual(unappliedAsset, ["the probe does not fail a slow rendering asset against the SLOW_SECONDS threshold: a 200 answered in 10-25s passes every scheduled check green (#518)"], unappliedAsset.join("\n"));
});

test("fixture: a probe without the retry warning, or whose warning is unguarded, is reported", () => {
  const silent = timingProbeProblems(
    TIMING_CHECK_YAML.split("\n").filter((l) => !l.includes("::warning::")).join("\n"),
  );
  assert.deepEqual(silent, ["the probe emits no warning when a 200 arrived only after curl retried past a transient fault: --retry masks up to two per URL and a masked intermittent fault otherwise leaves no trace (#518)"], silent.join("\n"));
  const unguarded = timingProbeProblems(TIMING_CHECK_YAML.replaceAll('[[ -s "$err" ]]', '[[ -n "$err" ]]'));
  assert.deepEqual(unguarded, ['the retry warning is not guarded by [[ -s "$err" ]]: it must fire exactly when the captured stderr shows curl retried'], unguarded.join("\n"));
});

const TIMING_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage over HTTPS and fails unless it returns
HTTP 200 with the site's bytes. It records how long every request took, fails
any page that answers slower than a 10-second slow-origin threshold, and
notes with a warning when a 200 arrived only after a retry masked a transient
fault.

## Likely causes and fixes

| Symptom | Cause | Action |
|---|---|---|
| 5xx | degradation | wait |
| Pages answer 200 but slower than the threshold | origin degradation | check status |
`;

test("fixture: a runbook that mentions timing, masked retries and the slow row passes", () => {
  assert.deepEqual(runbookTimingProblems(TIMING_RUNBOOK), []);
});

test("fixture: a runbook without the timing intro, the retry note or the slow row is reported", () => {
  const noTiming = runbookTimingProblems(TIMING_RUNBOOK.replace(" It records how long every request took, fails\nany page that answers slower than a 10-second slow-origin threshold, and", ""));
  assert.deepEqual(noTiming, ["the runbook intro does not say the availability job records how long each request took and fails slow responses (the slow-origin signal #518 added)"], noTiming.join("\n"));
  const noRetry = runbookTimingProblems(TIMING_RUNBOOK.replace(", and\nnotes with a warning when a 200 arrived only after a retry masked a transient\nfault.", "."));
  assert.deepEqual(noRetry, ["the runbook intro does not say a 200 that arrived only after a retry is reported with a warning (the masked-transient signal #518 added)"], noRetry.join("\n"));
  const noRow = runbookTimingProblems(TIMING_RUNBOOK.replace("| Pages answer 200 but slower than the threshold | origin degradation | check status |\n", ""));
  assert.deepEqual(noRow, ["runbooks/availability-failure.md has no triage row for a slow-but-200 response (the probe now fails on it)"], noRow.join("\n"));
});

// --- shortcut destination fixtures (#487) --------------------------------------

const DEST_CHECK_YAML = `name: x
jobs:
  availability:
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check live Pages availability
        shell: bash
        run: |
          declare -A DEST_STATUS_ALLOW=(
            ["https://discord.gg/invite"]="200 301"
            ["https://example.com/"]="200"
          )
          declare -A dest_shortcuts=()
          while IFS= read -r page; do
            shortcut="\${page#./}"
            meta="$(grep -Eoi '<meta[^>]+http-equiv[[:space:]]*=[[:space:]]*"refresh"[^>]*>' "$shortcut/index.html" | head -n 1 || true)"
            target="$(printf '%s\\n' "$meta" | sed -En 's/.*content[[:space:]]*=[[:space:]]*"[^"]*[Uu][Rr][Ll][[:space:]]*=[[:space:]]*([^"]+).*/\\1/p' | sed -e 's/&amp;/\\&/g')"
            if [[ -n "\${dest_shortcuts[$target]}" ]]; then
              dest_shortcuts["$target"]="\${dest_shortcuts[$target]}, /$shortcut/"
            else
              dest_shortcuts["$target"]="/$shortcut/"
            fi
          done < <(grep -rl 'http-equiv="refresh"' --include='index.html' --exclude-dir=.git . | sort)
          dest_probed=0
          if (( \${#dest_shortcuts[@]} == 0 )); then
            failed=$((failed + 1))
          fi
          for dest in "\${!dest_shortcuts[@]}"; do
            allowed="\${DEST_STATUS_ALLOW[$dest]-}"
            dest_probed=$((dest_probed + 1))
            if [[ -z "$allowed" ]]; then
              echo "::error::Shortcut destination $dest (from \${dest_shortcuts[$dest]}) has no DEST_STATUS_ALLOW entry"
              failed=$((failed + 1))
              continue
            fi
            status_time=$(curl --silent --show-error --fail --output "$body" \\
              --write-out '%{http_code} %{time_total}' --connect-timeout 10 --max-time 30 \\
              --retry 2 --retry-delay 5 "$dest" 2>"$err" || true)
            status="\${status_time%% *}"
            if [[ " $allowed " != *" $status "* ]]; then
              echo "::error::Shortcut destination $dest (from \${dest_shortcuts[$dest]}) returned HTTP $status (expected one of: $allowed)"
              failed=$((failed + 1))
              continue
            fi
            echo "Shortcut destination $dest (from \${dest_shortcuts[$dest]}) returned HTTP $status in \${duration}s"
          done
          echo "$failed of $((probed + asset_probed + video_probed + dest_probed + redirect_probed)) probed"
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

const FIXTURE_DESTS = new Map([
  ["https://discord.gg/invite", "/discord/"],
  ["https://example.com/", "/example/"],
]);

test("fixture: refreshTarget extracts the URL from a generated redirect page, unescaping entities", () => {
  assert.equal(refreshTarget('<meta http-equiv="refresh" content="0; url=https://discord.gg/kQbCKGySvp">'), "https://discord.gg/kQbCKGySvp");
  // The meeting-invite URL carries a query string; make-redirects.sh escapes
  // each & into the page, and the derivation must put them back.
  assert.equal(
    refreshTarget('<meta http-equiv="refresh" content="0; url=https://calendar.google.com/calendar/event?action=TEMPLATE&amp;tmeid=x&amp;tmsrc=y&amp;scp=ALL">'),
    "https://calendar.google.com/calendar/event?action=TEMPLATE&tmeid=x&tmsrc=y&scp=ALL",
  );
  assert.equal(refreshTarget('<meta http-equiv="refresh" content="0; url=https://example.com/ ">'), "https://example.com/");
  assert.equal(refreshTarget('<meta name="viewport" content="width=device-width">'), null, "no refresh meta");
  assert.equal(refreshTarget('<meta http-equiv="refresh" content="5">'), null, "no url= in the content");
  assert.equal(refreshTarget('<meta http-equiv="refresh">'), null, "no content attribute");
});

test("fixture: destStatusAllow parses the allowlist block, or reports it absent", () => {
  const script = availabilityScript(DEST_CHECK_YAML);
  assert.deepEqual([...destStatusAllow(script)], [
    ["https://discord.gg/invite", ["200", "301"]],
    ["https://example.com/", ["200"]],
  ]);
  assert.equal(destStatusAllow(script.replace("declare -A DEST_STATUS_ALLOW=(", "declare -A OTHER=(")), null);
});

test("fixture: an allowlist covering exactly the derived destinations passes", () => {
  const script = availabilityScript(DEST_CHECK_YAML);
  assert.deepEqual(destAllowlistProblems(script, FIXTURE_DESTS), []);
});

test("fixture: a destination without an entry, an unparseable target, a stale or malformed entry is reported", () => {
  const script = availabilityScript(DEST_CHECK_YAML);
  const missing = destAllowlistProblems(script, new Map([...FIXTURE_DESTS, ["https://twitch.tv/hivecommons", "/twitch/"]]));
  assert.deepEqual(missing, ["shortcut destination https://twitch.tv/hivecommons (from /twitch/) has no DEST_STATUS_ALLOW entry: declare the statuses it legitimately answers, or the probe silently skips it (#487)"], missing.join("\n"));
  const unparseable = destAllowlistProblems(script, new Map([[null, "/weird/"], ...FIXTURE_DESTS]));
  assert.deepEqual(unparseable, ["a committed redirect page (/weird/) carries a meta refresh whose target could not be parsed: the probe cannot know what to check"], unparseable.join("\n"));
  const stale = destAllowlistProblems(script.replace('["https://example.com/"]="200"', '["https://example.com/"]="200"\n            ["https://gone.example/"]="200"'), FIXTURE_DESTS);
  assert.deepEqual(stale, ["DEST_STATUS_ALLOW entry https://gone.example/ matches no committed redirect page's target: a stale entry hides a retargeted or removed shortcut"], stale.join("\n"));
  const notCode = destAllowlistProblems(script.replace('="200 301"', '="200 404"'), FIXTURE_DESTS);
  assert.deepEqual(notCode, ['DEST_STATUS_ALLOW entry https://discord.gg/invite declares "200 404": entries are space-separated 2xx/3xx HTTP codes'], notCode.join("\n"));
  const twice = destAllowlistProblems(script.replace('="200 301"', '="200 200"'), FIXTURE_DESTS);
  assert.deepEqual(twice, ["DEST_STATUS_ALLOW entry https://discord.gg/invite declares a status twice"], twice.join("\n"));
  assert.deepEqual(destAllowlistProblems("echo hi\n", FIXTURE_DESTS), ["the availability script declares no DEST_STATUS_ALLOW block"]);
});

test("fixture: a probe that discovers, unescapes, allowlists and curls the destinations passes", () => {
  assert.deepEqual(destinationProbeProblems(DEST_CHECK_YAML, { destinations: FIXTURE_DESTS }), []);
});

test("fixture: an absent availability job or run block is reported, not crashed on", () => {
  assert.deepEqual(destinationProbeProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n"), ["links.yml has no availability job"]);
  const noRun = DEST_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  assert.deepEqual(destinationProbeProblems(noRun), ["availability job has no `run: |` script to check"]);
});

test("fixture: an undeclared allowlist, an undiscovered page list or a dropped unescape is reported", () => {
  const undeclared = destinationProbeProblems(DEST_CHECK_YAML.replace("declare -A DEST_STATUS_ALLOW=(", "declare -A OTHER=("));
  assert.deepEqual(undeclared, [
    "the probe declares no DEST_STATUS_ALLOW per-destination status allowlist: a destination that legitimately answers something other than 200 has nowhere to be documented",
  ], undeclared.join("\n"));
  const hardcoded = destinationProbeProblems(DEST_CHECK_YAML.replace("done < <(grep -rl 'http-equiv=\"refresh\"' --include='index.html' --exclude-dir=.git . | sort)", "done < <(printf '%s\\n' ./discord/index.html)"));
  assert.deepEqual(hardcoded, ['the probe does not discover the committed redirect pages (grep -rl \'http-equiv="refresh"\'): a hardcoded destination list rots when a shortcut is added, retargeted or removed'], hardcoded.join("\n"));
  const noUnescape = destinationProbeProblems(DEST_CHECK_YAML.split("\n").filter((l) => !l.includes("&amp;")).join("\n"));
  assert.deepEqual(noUnescape, ["the destination derivation does not HTML-unescape the refresh target (make-redirects.sh escapes & into &amp;): the probe would curl a URL that is not the one visitors land on"], noUnescape.join("\n"));
});

test("fixture: a missing-entry default, a missing-entry failure, a dropped curl or status comparison is reported", () => {
  const noDefault = destinationProbeProblems(DEST_CHECK_YAML.replace('allowed="${DEST_STATUS_ALLOW[$dest]-}"', 'allowed="${DEST_STATUS_ALLOW[$dest]}"'));
  assert.deepEqual(noDefault, ["the destination probe does not look up its DEST_STATUS_ALLOW entry with a missing-entry default: a new shortcut's destination would be silently skipped or crash the probe"], noDefault.join("\n"));
  const noEntryFailure = destinationProbeProblems(DEST_CHECK_YAML.replace('if [[ -z "$allowed" ]]; then', "if false; then"));
  assert.deepEqual(noEntryFailure, ['the destination probe does not fail a destination with no DEST_STATUS_ALLOW entry ([[ -z "$allowed" ]]): a new shortcut must declare its statuses, not pass unprobed'], noEntryFailure.join("\n"));
  const noCurl = destinationProbeProblems(DEST_CHECK_YAML.replace('5 "$dest" 2>"$err"', '5 "$url" 2>"$err"'));
  assert.deepEqual(noCurl, ['the destination probe never curls the derived destinations ("$dest")'], noCurl.join("\n"));
  const noCompare = destinationProbeProblems(DEST_CHECK_YAML.replace('if [[ " $allowed " != *" $status "* ]]; then', 'if [[ "$status" != 200 ]]; then'));
  assert.deepEqual(noCompare, ['the destination probe does not compare the answered status against the entry\'s declared statuses (" $allowed " vs *" $status "*): a 404 from an expired invite would pass'], noCompare.join("\n"));
});

test("fixture: a silent probe, a vacuous pass or a failure summary that drops the destinations is reported", () => {
  const silent = destinationProbeProblems(DEST_CHECK_YAML.split("\n").filter((l) => !l.includes("::error::Shortcut destination")).join("\n"));
  assert.deepEqual(silent, ["the probe reports no shortcut-destination errors: a dead or expired destination would pass silently"], silent.join("\n"));
  const vacuous = destinationProbeProblems(DEST_CHECK_YAML.split("\n").filter((l) => !l.includes("${#dest_shortcuts[@]}")).join("\n"));
  assert.deepEqual(vacuous, ["the destination probe has no empty-derivation guard: with no redirect pages found it would pass vacuously"], vacuous.join("\n"));
  const noSummary = destinationProbeProblems(DEST_CHECK_YAML.replace("video_probed + dest_probed", "video_probed"));
  assert.deepEqual(noSummary, ["the final failure summary does not count the probed shortcut destinations alongside the pages, rendering assets and featured talks"], noSummary.join("\n"));
});

const DEST_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage over HTTPS and fails unless it returns
HTTP 200 with the site's bytes. It also probes each shortcut redirect's
destination — the external URL the committed redirect page's meta-refresh
sends visitors to — and fails unless it answers one of the statuses declared
for it.

## Likely causes and fixes

| Symptom | Cause | Action |
|---|---|---|
| 5xx | degradation | wait |
| A shortcut destination fails: the redirect's target answers a status not declared for it | the external service moved or expired | fix the MAP in make-redirects.sh, not the Pages deploy |
`;

test("fixture: a runbook that mentions destination probing in the intro and covers the symptom passes", () => {
  assert.deepEqual(runbookDestinationProblems(DEST_RUNBOOK), []);
  const noIntro = runbookDestinationProblems(DEST_RUNBOOK.replace(/ It also probes[\s\S]*?declared\nfor it\./, ""));
  assert.deepEqual(noIntro, ["the runbook intro does not say the availability job also probes the shortcut redirects' destinations (the external services visitors land on)"], noIntro.join("\n"));
  const noRow = runbookDestinationProblems(DEST_RUNBOOK.replace("| A shortcut destination fails: the redirect's target answers a status not declared for it | the external service moved or expired | fix the MAP in make-redirects.sh, not the Pages deploy |\n", ""));
  assert.deepEqual(noRow, ["runbooks/availability-failure.md has no triage row for a failing shortcut destination (the probe now fails on it)"], noRow.join("\n"));
});

// --- the real workflow -----------------------------------------------------

test("check-links.sh declares at least one PROJECT_SITES prefix and each is a /-delimited directory path", () => {
  const prefixes = projectSitePrefixes(readFileSync(CHECKER, "utf8"));
  assert.ok(prefixes.includes("/software-factory/"), `the homepage embeds /software-factory/; parsed: ${JSON.stringify(prefixes)}`);
  for (const prefix of prefixes) assert.match(prefix, /^\/[^\s/]+(\/[^\s/]+)*\/$/, `${prefix} is not a /-delimited directory prefix`);
});

test("links.yml availability job probes every canonical page, project site, 404.html and a redirect, each a committed page or a project-site path", () => {
  const urls = probedUrls(readFileSync(WORKFLOW, "utf8"));
  const sitemap = sitemapLocs(readFileSync(join(ROOT, "sitemap.xml"), "utf8"));
  const projectSites = projectSitePrefixes(readFileSync(CHECKER, "utf8"));
  assert.deepEqual(
    probeListProblems(urls, { sitemap, projectSites }),
    [],
    "the availability probe list in .github/workflows/links.yml drifted from the committed site (fixing it needs a workflow edit)",
  );
});

test("runbooks/availability-failure.md names exactly the paths the links.yml availability job probes", () => {
  const urls = probedUrls(readFileSync(WORKFLOW, "utf8"));
  assert.deepEqual(
    runbookProblems(urls, readFileSync(RUNBOOK, "utf8")),
    [],
    "the availability runbook's probe list drifted from .github/workflows/links.yml; update the runbook intro (or, if a probe was dropped, the workflow)",
  );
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

test("links.yml availability probe keeps the body and fails a wrong-content 200 with markers derived from the checkout", () => {
  assert.deepEqual(
    bodyCheckProblems(readFileSync(WORKFLOW, "utf8"), {
      checker: readFileSync(CHECKER, "utf8"),
      indexHtml: readFileSync(join(ROOT, "index.html"), "utf8"),
    }),
    [],
    "the availability probe in .github/workflows/links.yml no longer checks response bodies: a parked domain or placeholder page served with 200 passes it (#439)",
  );
});

test("runbooks/availability-failure.md triage table covers a 200 with wrong content", () => {
  assert.deepEqual(runbookWrongContentProblems(readFileSync(RUNBOOK, "utf8")), []);
});

test("links.yml availability probe fetches the homepage's rendering assets, derived from the checkout", () => {
  const indexHtml = readFileSync(join(ROOT, "index.html"), "utf8");
  const cssFiles = {};
  for (const href of indexStylesheetHrefs(indexHtml)) {
    cssFiles[href] = readFileSync(join(ROOT, href.slice(1)), "utf8");
  }
  assert.deepEqual(
    assetProbeProblems(readFileSync(WORKFLOW, "utf8"), { indexHtml, cssFiles, root: ROOT }),
    [],
    "the availability probe in .github/workflows/links.yml no longer fetches the homepage's rendering assets: a 404'd or wrong-content stylesheet or font on the deployed origin passes every scheduled check (#484)",
  );
});

test("runbooks/availability-failure.md says the job probes rendering assets and covers the asset-failure symptom", () => {
  assert.deepEqual(runbookAssetProblems(readFileSync(RUNBOOK, "utf8")), []);
});

test("links.yml availability probe asks YouTube's oEmbed endpoint about every embedded video, derived from the checkout", () => {
  assert.deepEqual(
    videoProbeProblems(readFileSync(WORKFLOW, "utf8"), {
      htmlFiles: { "index.html": readFileSync(join(ROOT, "index.html"), "utf8") },
    }),
    [],
    "the availability probe in .github/workflows/links.yml no longer checks the featured talks' playability: the embed endpoint answers HTTP 200 with an error player for a deleted or private video, so a removed talk keeps every scheduled check green while visitors see the error player (#510)",
  );
});

test("the homepage's embedded video ids are exactly the two talks featured-video.test.mjs pins", () => {
  // While the talks exist, the derivation must find them: featured-video.test.mjs
  // pins the section's iframes to youtube-nocookie.com, and this pins the
  // extraction to those iframes, so neither can drift to a shape the probe's
  // grep silently misses (a probe with nothing to check passes vacuously).
  assert.deepEqual(embeddedVideoIds(readFileSync(join(ROOT, "index.html"), "utf8")), ["bUhCBYi4dys", "TidpxLvNwFU"]);
});

test("runbooks/availability-failure.md says the job probes the featured talks and covers the unavailable-talk symptom", () => {
  assert.deepEqual(runbookVideoProblems(readFileSync(RUNBOOK, "utf8")), []);
});

test("links.yml availability probe times every request, fails slow origins and unmasks retries", () => {
  assert.deepEqual(
    timingProbeProblems(readFileSync(WORKFLOW, "utf8")),
    [],
    "the availability probe in .github/workflows/links.yml no longer records response durations or retry-masked transients: a slow-but-alive origin passes every scheduled check green and an intermittent fault that --retry absorbs leaves no trace (#518)",
  );
});

test("runbooks/availability-failure.md says the job times responses and covers the slow-origin symptom", () => {
  assert.deepEqual(runbookTimingProblems(readFileSync(RUNBOOK, "utf8")), []);
});

test("links.yml availability probe requires the insecure origin to redirect to https", () => {
  assert.deepEqual(
    httpsEnforcementProblems(readFileSync(WORKFLOW, "utf8")),
    [],
    'the availability probe in .github/workflows/links.yml never fetches the insecure origin: with Pages "Enforce HTTPS" off the site serves plain HTTP and every check stays green (#502)',
  );
});

test("runbooks/availability-failure.md says the job probes the insecure origin and covers the enforcement symptom", () => {
  assert.deepEqual(runbookHttpsProblems(readFileSync(RUNBOOK, "utf8")), []);
});

test("links.yml availability probe covers the non-apex www origin", () => {
  assert.deepEqual(
    wwwProbeProblems(readFileSync(WORKFLOW, "utf8")),
    [],
    "the availability probe in .github/workflows/links.yml no longer covers the non-apex www origin: a visitor-facing entry origin can fail TLS in production with every scheduled check green (#496)",
  );
});

test("runbooks/availability-failure.md names the www probe and covers the www TLS symptom", () => {
  assert.deepEqual(runbookWwwProblems(readFileSync(RUNBOOK, "utf8")), []);
});

test("links.yml availability probe derives the shortcut redirects' destinations from the committed tree and checks them against the declared allowlist", () => {
  assert.deepEqual(
    destinationProbeProblems(readFileSync(WORKFLOW, "utf8"), { destinations: committedRedirectDestinations() }),
    [],
    "the availability probe in .github/workflows/links.yml no longer probes the shortcut redirects' destinations: an expired Discord invite or a moved Google document keeps every 6-hourly check green for up to a week while every visitor clicking the shortcut hits a dead end (#487)",
  );
});

test("the committed redirect pages yield https destinations the derivation can parse, with their entities unescaped", () => {
  const dests = committedRedirectDestinations();
  assert.ok(dests.size >= 1, "no redirect pages found in the tree: the destination probe would pass vacuously");
  for (const [dest, shortcuts] of dests) {
    assert.ok(dest && dest.startsWith("https://"), `${shortcuts} has a refresh target that is not an https URL: ${dest}`);
    assert.ok(!dest.includes("&amp;"), `${shortcuts} still carries an escaped entity: ${dest}`);
  }
  // The meeting-invite and calendar URLs carry query strings, so at least one
  // derived destination must contain a raw & — the unescape really ran.
  assert.ok([...dests.keys()].some((d) => d.includes("&")), "no derived destination carries a query string: the fixture pages no longer exercise the unescape");
});

test("runbooks/availability-failure.md says the job probes the shortcut destinations and covers the destination-failure symptom", () => {
  assert.deepEqual(runbookDestinationProblems(readFileSync(RUNBOOK, "utf8")), []);
});

#!/usr/bin/env node
// Rendering-asset (#484) and featured-talk (#510) checks of the
// availability-probes gate: the probe must fetch the homepage's rendering
// assets and ask YouTube's oEmbed endpoint about every embedded video, both
// derived from the checkout so the lists cannot rot, and the runbook must
// cover both symptoms. One of four files of the gate (split in #561 so
// concurrent PRs stop colliding on one file): the overview, the shared
// parsing helpers and the probe-list rules live in
// scripts/availability-probes.test.mjs, which this file imports. Each rule
// has a fixture self-test. Zero dependencies.
// Usage: node --test scripts/availability-probes*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { availabilityScript, siteUrlToFile, SITE_ORIGIN, ROOT, WORKFLOW, RUNBOOK } from "./availability-probes.test.mjs";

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

// --- the real workflow ---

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

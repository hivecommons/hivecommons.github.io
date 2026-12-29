#!/usr/bin/env node
// Response-body checks of the availability-probes gate (#439): a 200 is not
// proof the right bytes were served — a parked domain or a placeholder page
// answers 200 too — so the probe must keep each fetched body and fail on
// wrong content, and the runbook's triage table must cover the symptom. The
// same blind spot sits on the not-found side of the origin (#616): every
// probed URL is a valid path plus /404.html by direct URL, and a direct
// fetch of /404.html is served with HTTP 200 like any file, so nothing
// observes how unknown paths are served — the probe must request one
// guaranteed-nonexistent path and require both halves of the mapping (HTTP
// 404 exactly, and the custom error page's body), with the runbook covering
// that symptom too. The probe must also bound the software-factory
// document's size against the front door's first-load budget (#633): that
// document is the front door's dominant first-load cost and is served by a
// sibling Pages repo whose deploy path carries no pull request, so its
// growth is invisible to every other check — the rules and their why live
// with the siblingBudgetProblems function below. One of
// four files of the gate (split in #561 so concurrent PRs stop colliding
// on one file): the overview, the shared parsing helpers and the probe-list
// rules live in scripts/availability-probes.test.mjs, which this file
// imports. Each rule has a fixture self-test. Zero dependencies.
// Usage: node --test scripts/availability-probes*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { availabilityScript, isProjectSitePath, probedUrls, projectSitePrefixes, siteUrlToFile, SITE_ORIGIN, ROOT, WORKFLOW, CHECKER, RUNBOOK } from "./availability-probes.test.mjs";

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
  // #484) carry the `*.css` scope, and the unknown-path probe (#616) asserts
  // the inverse — the error page's body must appear on a nonexistent path
  // (`! grep -Eq`) — so neither is a page probe: no 404.html skip applies to
  // them, and the not-found assertion has its own rule below.
  const softLines = script.split("\n").filter((l) => l.includes('grep -Eq "$SOFT_404_RE"') && !l.includes("*.css") && !/!\s*grep -Eq/.test(l));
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
  // The feed is XML no visitor opens, so only this marker sees wrong bytes there (#631).
  const feedAsserted = script.split("\n").some((l) => /==[^\n]*\/news\/feed\.xml[^\n]*! grep -qF '<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom"'/.test(l));
  if (probedUrls(yaml)?.includes(`${SITE_ORIGIN}/news/feed.xml`) && !feedAsserted) {
    problems.push("the probe does not require the Atom <feed> root element in the live /news/feed.xml body");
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

// --- unknown-path 404 mapping (#616) -----------------------------------------

// The probe list requests only valid paths plus /404.html by direct URL, and
// a direct fetch of /404.html is served with HTTP 200 like any file — it
// proves the error page was deployed, not that unknown paths map to it. If
// the Pages build or serving stops routing unknown paths to the custom 404
// page (a _config.yml/permalink change, a build where 404.html lands at the
// wrong depth, a Pages platform behavior change), every visitor following a
// stale external link or a typo gets the generic platform error page with no
// path back to the site — the custom page's link back to / is the recovery
// path — while every scheduled check stays green; if unknown paths answer
// HTTP 200 with real content instead, typo'd and stale URLs become silently
// indexable duplicates. The job must therefore request one
// guaranteed-nonexistent path and assert both halves of the mapping: the
// status is exactly HTTP 404, and the body matches SOFT_404_RE (the custom
// error page, not the platform default and not a 200). The path must be a
// fixed site path that resolves to no committed page and sits under no
// PROJECT_SITES prefix (a sibling repo's serving is not this origin's), so
// it cannot silently become real or point at another origin, and the failure
// must count into the same summary so it reaches availability-alert
// unchanged.
export function notFoundProbeProblems(yaml, { root = ROOT, checker } = {}) {
  const problems = [];
  const job = /^\s{2}availability:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return ["links.yml has no availability job"];
  const script = availabilityScript(yaml);
  if (!script) return ["availability job has no `run: |` script to check"];
  const lines = script.split("\n");
  // Backslash continuations joined so the not-found curl is one line.
  const joined = script.replace(/\\\r?\n/g, " ").split("\n");
  // Unanchored leading whitespace: availabilityScript keeps residual indent
  // on stripped lines when the availability job carries steps after the run
  // block (the block capture runs past the run block into them).
  const assignment = /^\s*notfound_url="(https:\/\/hivecommons\.dev\/[^"]+)"/m.exec(script);
  if (!assignment) {
    return [...problems, "the probe defines no notfound_url: no nonexistent path is ever requested, so the live origin's 404-serving behavior is unobserved (#616)"];
  }
  const url = assignment[1];
  const path = url.slice("https://hivecommons.dev".length);
  if (!/^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*\/$/.test(path)) {
    problems.push(`notfound_url ${url} is not a bare lowercase /-rooted directory path: keep it a fixed simple string so it cannot collide with a real page's shape`);
  }
  if (siteUrlToFile(url, root) !== null) {
    problems.push(`notfound_url ${url} resolves to a committed page: the "nonexistent" path exists in the tree, so the probe no longer observes unknown-path serving (retarget it to a path nothing serves)`);
  }
  if (checker !== undefined && isProjectSitePath(path, projectSitePrefixes(checker))) {
    problems.push(`notfound_url ${url} sits under a PROJECT_SITES prefix: a sibling Pages repo serves that path, so its 404 behavior is not this origin's (#616)`);
  }
  if (!joined.some((l) => l.includes("curl") && l.includes('"$notfound_url"'))) {
    problems.push('the probe never curls the nonexistent path ("$notfound_url"): the live origin\'s 404-serving behavior stays unobserved (#616)');
  }
  if (!lines.some((l) => l.includes("[[") && l.includes('"$notfound_status"') && l.includes("!= 404"))) {
    problems.push('the unknown-path probe does not require HTTP 404 exactly ("$notfound_status" != 404): a 200 on unknown paths makes typo\'d and stale URLs silently indexable duplicates, and any other status is a broken mapping (#616)');
  }
  if (!lines.some((l) => /!\s*grep -Eq "\$SOFT_404_RE"/.test(l))) {
    problems.push('the unknown-path probe does not require the custom error page\'s body (! grep -Eq "$SOFT_404_RE"): the platform default error page served on unknown paths would pass (#616)');
  }
  if (!lines.some((l) => l.includes("::error::") && l.includes("$notfound_url"))) {
    problems.push("the unknown-path probe reports no errors: a broken 404 mapping would pass silently (#616)");
  }
  if (!/redirect_probed \+ notfound_probed/.test(script)) {
    problems.push("the final failure summary does not count the unknown-path probe alongside the pages, rendering assets, featured talks, shortcut destinations and the insecure-origin redirect (#616)");
  }
  return problems;
}

// The probe can now fail on the unknown-path 404 mapping; the runbook intro
// must say the job requests a nonexistent path and requires its 404 answer,
// and its triage table must cover the broken-mapping symptom.
export function runbookNotFoundProblems(markdown) {
  const problems = [];
  const intro = markdown.split(/^## /m)[0];
  if (!/nonexistent|unknown path/i.test(intro)) {
    problems.push("the runbook intro does not say the availability job also requests a nonexistent path and requires its 404 answer (the #616 signal)");
  }
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /nonexistent|unknown path/i.test(l) && /404/.test(l))) {
    problems.push("runbooks/availability-failure.md has no triage row for the unknown-path 404 mapping failing (the probe now fails on it)");
  }
  return problems;
}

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

test("fixture: the unknown-path probe's inverted soft-404 assertion needs no /404.html skip, and cannot stand in for the page loop's check", () => {
  const withNotfound = BODY_CHECK_YAML.replace(
    "          done\n",
    '          done\n          if [[ "$notfound_status" == 404 ]] && ! grep -Eq "$SOFT_404_RE" "$body"; then\n            continue\n          fi\n',
  );
  assert.deepEqual(bodyCheckProblems(withNotfound, { checker: BODY_CHECKER, indexHtml: BODY_INDEX }), []);
  const onlyInverted = BODY_CHECK_YAML
    .replace('if [[ "$url" != https://hivecommons.dev/404.html ]] && grep -Eq "$SOFT_404_RE" "$body"; then\n', "true\n")
    .replace("          done\n", '          done\n          ! grep -Eq "$SOFT_404_RE" "$body"\n');
  const p = bodyCheckProblems(onlyInverted, { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(p, ['the probe does not apply SOFT_404_RE to the fetched page body (grep -Eq "$SOFT_404_RE")'], p.join("\n"));
});

test("fixture: a <title> assertion that is missing, underived or unscoped is reported", () => {
  const underived = bodyCheckProblems(BODY_CHECK_YAML.replace(/expected_title=.*\n/, 'expected_title="Hive Commons"\n'), { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(underived, ["the probe does not derive the homepage's expected <title> from the committed index.html"], underived.join("\n"));
  const missing = bodyCheckProblems(BODY_CHECK_YAML.replace('if [[ "$url" == https://hivecommons.dev/ ]] && ! grep -qF "<title>$expected_title</title>" "$body"; then\n', "true\n"), { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(missing, ["the probe does not assert that the homepage body carries the expected <title>"], missing.join("\n"));
  const unscoped = bodyCheckProblems(BODY_CHECK_YAML.replace('if [[ "$url" == https://hivecommons.dev/ ]] && ! grep -qF "<title>$expected_title</title>" "$body"; then', 'if ! grep -qF "<title>$expected_title</title>" "$body"; then'), { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(unscoped, ["the <title> assertion must be scoped to the homepage probe (== https://hivecommons.dev/)"], unscoped.join("\n"));
});

test("fixture: a probed Atom feed without its <feed> root assertion is reported", () => {
  const probed = BODY_CHECK_YAML.replace("https://hivecommons.dev/404.html; do", "https://hivecommons.dev/404.html https://hivecommons.dev/news/feed.xml; do");
  const p = bodyCheckProblems(probed, { checker: BODY_CHECKER, indexHtml: BODY_INDEX });
  assert.deepEqual(p, ["the probe does not require the Atom <feed> root element in the live /news/feed.xml body"], p.join("\n"));
  const asserted = probed.replace("          done\n", `            if [[ "$url" == https://hivecommons.dev/news/feed.xml ]] && ! grep -qF '<feed xmlns="http://www.w3.org/2005/Atom"' "$body"; then\n              continue\n            fi\n          done\n`);
  assert.deepEqual(bodyCheckProblems(asserted, { checker: BODY_CHECKER, indexHtml: BODY_INDEX }), []);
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

// --- unknown-path 404 mapping fixtures (#616) ---------------------------------

// Unlike BODY_CHECKER, carries a PROJECT_SITES prefix so the rule's
// sibling-site check has something to see.
const NOTFOUND_CHECKER = `SOFT_404_RE="Page Not Found"

PROJECT_SITES=(
  /software-factory/
)
`;

const NOTFOUND_CHECK_YAML = `name: x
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
          body="$(mktemp)"
          err="$(mktemp)"
          probed=0
          failed=0
          for url in https://hivecommons.dev/ https://hivecommons.dev/404.html; do
            status=$(curl --silent --show-error --fail --output "$body" \\
              --write-out '%{http_code} %{time_total}' "$url" 2>"$err" || true)
            probed=$((probed + 1))
          done
          redirect_probed=0
          notfound_probed=0
          notfound_url="https://hivecommons.dev/404-probe-nonexistent/"
          status_time=$(curl --silent --show-error --fail-with-body --output "$body" \\
            --write-out '%{http_code} %{time_total}' --connect-timeout 10 --max-time 30 \\
            --retry 2 --retry-delay 5 "$notfound_url" 2>"$err" || true)
          notfound_status="\${status_time%% *}"
          if [[ "$notfound_status" != 404 ]]; then
            echo "::error::Live page $notfound_url returned HTTP $notfound_status (expected 404)"
            if [[ -s "$err" ]]; then
              sed 's/^/  /' "$err"
            fi
            failed=$((failed + 1))
          elif ! grep -Eq "$SOFT_404_RE" "$body"; then
            echo "::error::Live page $notfound_url returned HTTP 404 without the custom error page's body"
            failed=$((failed + 1))
          fi
          echo "$failed of $((probed + redirect_probed + notfound_probed)) probed"
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

test("fixture: a probe that requests a nonexistent path, requires 404 and the error page's body passes", () => {
  assert.deepEqual(notFoundProbeProblems(NOTFOUND_CHECK_YAML, { checker: NOTFOUND_CHECKER }), []);
});

test("fixture: an absent availability job or run block is reported, not crashed on", () => {
  assert.deepEqual(notFoundProbeProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n"), ["links.yml has no availability job"]);
  const noRun = NOTFOUND_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  assert.deepEqual(notFoundProbeProblems(noRun), ["availability job has no `run: |` script to check"]);
});

test("fixture: a probe with no notfound_url, or one that never curls it, is reported", () => {
  const none = notFoundProbeProblems(NOTFOUND_CHECK_YAML.replace(/notfound_url=.*\n/, 'other_url="https://hivecommons.dev/404-probe-nonexistent/"\n'), { checker: NOTFOUND_CHECKER });
  assert.deepEqual(none, ["the probe defines no notfound_url: no nonexistent path is ever requested, so the live origin's 404-serving behavior is unobserved (#616)"], none.join("\n"));
  const uncalled = notFoundProbeProblems(NOTFOUND_CHECK_YAML.replace('5 "$notfound_url" 2>"$err"', '5 "$url" 2>"$err"'), { checker: NOTFOUND_CHECKER });
  assert.deepEqual(uncalled, ['the probe never curls the nonexistent path ("$notfound_url"): the live origin\'s 404-serving behavior stays unobserved (#616)'], uncalled.join("\n"));
});

test("fixture: a notfound_url that resolves to a committed page, sits under a project site, or is not a simple path is reported", () => {
  const real = notFoundProbeProblems(NOTFOUND_CHECK_YAML.replace("https://hivecommons.dev/404-probe-nonexistent/", "https://hivecommons.dev/stories/"), { checker: NOTFOUND_CHECKER });
  assert.deepEqual(real, ['notfound_url https://hivecommons.dev/stories/ resolves to a committed page: the "nonexistent" path exists in the tree, so the probe no longer observes unknown-path serving (retarget it to a path nothing serves)'], real.join("\n"));
  const sibling = notFoundProbeProblems(NOTFOUND_CHECK_YAML.replace("https://hivecommons.dev/404-probe-nonexistent/", "https://hivecommons.dev/software-factory/nonexistent/"), { checker: NOTFOUND_CHECKER });
  assert.deepEqual(sibling, ["notfound_url https://hivecommons.dev/software-factory/nonexistent/ sits under a PROJECT_SITES prefix: a sibling Pages repo serves that path, so its 404 behavior is not this origin's (#616)"], sibling.join("\n"));
  const fancy = notFoundProbeProblems(NOTFOUND_CHECK_YAML.replace("https://hivecommons.dev/404-probe-nonexistent/", "https://hivecommons.dev/404_Probe.XYZ/"), { checker: NOTFOUND_CHECKER });
  assert.deepEqual(fancy, ["notfound_url https://hivecommons.dev/404_Probe.XYZ/ is not a bare lowercase /-rooted directory path: keep it a fixed simple string so it cannot collide with a real page's shape"], fancy.join("\n"));
});

test("fixture: a missing 404-status assertion, body assertion, error report or summary count is reported", () => {
  const noStatus = notFoundProbeProblems(NOTFOUND_CHECK_YAML.replace('if [[ "$notfound_status" != 404 ]]; then', 'if [[ "$notfound_status" != 403 ]]; then'), { checker: NOTFOUND_CHECKER });
  assert.deepEqual(noStatus, ['the unknown-path probe does not require HTTP 404 exactly ("$notfound_status" != 404): a 200 on unknown paths makes typo\'d and stale URLs silently indexable duplicates, and any other status is a broken mapping (#616)'], noStatus.join("\n"));
  const noBody = notFoundProbeProblems(NOTFOUND_CHECK_YAML.split("\n").filter((l) => !l.includes('elif ! grep -Eq "$SOFT_404_RE" "$body"')).join("\n"), { checker: NOTFOUND_CHECKER });
  assert.deepEqual(noBody, ['the unknown-path probe does not require the custom error page\'s body (! grep -Eq "$SOFT_404_RE"): the platform default error page served on unknown paths would pass (#616)'], noBody.join("\n"));
  const silent = notFoundProbeProblems(NOTFOUND_CHECK_YAML.split("\n").filter((l) => !l.includes("::error::")).join("\n"), { checker: NOTFOUND_CHECKER });
  assert.deepEqual(silent, ["the unknown-path probe reports no errors: a broken 404 mapping would pass silently (#616)"], silent.join("\n"));
  const noSummary = notFoundProbeProblems(NOTFOUND_CHECK_YAML.replace("redirect_probed + notfound_probed", "redirect_probed"), { checker: NOTFOUND_CHECKER });
  assert.deepEqual(noSummary, ["the final failure summary does not count the unknown-path probe alongside the pages, rendering assets, featured talks, shortcut destinations and the insecure-origin redirect (#616)"], noSummary.join("\n"));
});

const NOTFOUND_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage over HTTPS and also requests one
guaranteed-nonexistent path, failing unless it answers exactly 404 with the
custom error page's body.

## Likely causes and fixes

| Symptom | Cause | Action |
|---|---|---|
| 5xx | degradation | wait |
| The unknown-path 404 mapping fails: the nonexistent path answers a status other than 404 | the build stopped routing unknown paths to the custom 404 page | compare the served body with the committed error page |
`;

test("fixture: a runbook that mentions the nonexistent-path probe in the intro and covers the symptom passes", () => {
  assert.deepEqual(runbookNotFoundProblems(NOTFOUND_RUNBOOK), []);
  const noIntro = runbookNotFoundProblems(NOTFOUND_RUNBOOK.replace(/ and also requests one\nguaranteed-nonexistent path, failing unless it answers exactly 404 with the\ncustom error page's body\./, "."));
  assert.deepEqual(noIntro, ["the runbook intro does not say the availability job also requests a nonexistent path and requires its 404 answer (the #616 signal)"], noIntro.join("\n"));
  const noRow = runbookNotFoundProblems(NOTFOUND_RUNBOOK.replace("| The unknown-path 404 mapping fails: the nonexistent path answers a status other than 404 | the build stopped routing unknown paths to the custom 404 page | compare the served body with the committed error page |\n", ""));
  assert.deepEqual(noRow, ["runbooks/availability-failure.md has no triage row for the unknown-path 404 mapping failing (the probe now fails on it)"], noRow.join("\n"));
});

// --- software-factory size allowance (#633) -----------------------------------

// The homepage's opening section embeds /software-factory/ as a same-origin
// iframe, and that document is the front door's dominant first-load cost —
// larger than the site's own stylesheet and homepage combined. It is served
// by a sibling Pages repo whose documented deploy path is a copy-and-push
// with no pull request and no checks, so its weight can grow on the live
// domain while every check in this repository stays green (#630 audits that
// repo's accessibility boundary; this is the weight half). The 6-hourly probe
// already fetches the document and keeps its body, so it must also fail when
// the served bytes exceed the allowance the repository's first-load budget
// pins for the iframe — with zero visitor tracking (#480) and no request
// logs, this probe is the only signal that can ever arrive. The allowance
// must be derived from the module that owns the budget
// (scripts/viewport-layout_weight.mjs — the same one-definition rule as
// SOFT_404_RE from check-links.sh), so the workflow and the viewport gate's
// hermetic measurement cannot drift apart; the comparison must be scoped to
// the software-factory probe, the one sibling document the front door embeds
// (the benchmarks project site is linked from the homepage, not embedded in
// it); and an unparseable pin must fail the job rather than silently
// disabling the check.
export function siblingBudgetProblems(yaml, { weightModule } = {}) {
  const problems = [];
  const job = /^\s{2}availability:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return ["links.yml has no availability job"];
  const script = availabilityScript(yaml);
  if (!script) return [...problems, "availability job has no `run: |` script to check"];
  const lines = script.split("\n");
  if (!lines.some((l) => l.includes("sibling_budget=") && l.includes("viewport-layout_weight.mjs"))) {
    problems.push("the probe does not derive the software-factory size allowance from scripts/viewport-layout_weight.mjs (one definition with the viewport gate's budget; a copy hardcoded in the workflow rots)");
  }
  if (!lines.some((l) => l.includes('-z "$sibling_budget"'))) {
    problems.push('the probe does not fail when the allowance derivation comes up empty ([[ -z "$sibling_budget" ]]): a drifted pin would silently disable the size check');
  }
  if (!lines.some((l) => l.includes("wc -c") && l.includes('"$body"'))) {
    problems.push('the probe does not measure the fetched software-factory body\'s size (wc -c < "$body"): a sibling repo that grew the homepage\'s iframe passes every scheduled check green (#633)');
  }
  if (!/\(\(\s*sibling_bytes\s*>\s*sibling_budget\s*\)\)/.test(script)) {
    problems.push("the probe never compares the software-factory document's size against the derived allowance ((( sibling_bytes > sibling_budget ))): the sibling's growth would pass unreported (#633)");
  }
  if (!lines.some((l) => /==\s*https:\/\/hivecommons\.dev\/software-factory\//.test(l))) {
    problems.push("the size comparison must be scoped to the software-factory probe (== https://hivecommons.dev/software-factory/), the one sibling document the front door embeds — benchmarks is linked, not embedded");
  }
  if (!lines.some((l) => l.includes("::error::") && l.includes("first-load budget"))) {
    problems.push("the over-budget software-factory document is not reported with an error annotation naming the first-load budget: the growth would fail the job with no symptom to triage (#633)");
  }
  if (weightModule !== undefined && !/export const SIBLING_IFRAME_BUDGET_BYTES = \d+/.test(weightModule)) {
    problems.push("scripts/viewport-layout_weight.mjs no longer exports SIBLING_IFRAME_BUDGET_BYTES = <number>; the workflow derivation and this rule both need it");
  }
  return problems;
}

// The probe can now fail on the software-factory document exceeding its
// pinned allowance; the runbook intro must say the job bounds that
// document's size, and its triage table must cover the over-budget symptom.
export function runbookSiblingBudgetProblems(markdown) {
  const problems = [];
  const intro = markdown.split(/^## /m)[0];
  if (!/software-factory[\s\S]*first-load budget|first-load budget[\s\S]*software-factory/.test(intro)) {
    problems.push("the runbook intro does not say the availability job also bounds the software-factory document's size against the front door's first-load budget (the #633 signal)");
  }
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /software-factory/.test(l) && /(allowance|first-load budget)/.test(l))) {
    problems.push("runbooks/availability-failure.md has no triage row for the software-factory document exceeding its pinned size allowance (the probe now fails on it)");
  }
  return problems;
}

const SIBLING_CHECK_YAML = `name: x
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
          sibling_budget="$(sed -n 's/^export const SIBLING_IFRAME_BUDGET_BYTES = \\([0-9]\\+\\).*/\\1/p' scripts/viewport-layout_weight.mjs)"
          if [[ -z "$sibling_budget" ]]; then
            echo "::error::Could not derive SIBLING_IFRAME_BUDGET_BYTES from scripts/viewport-layout_weight.mjs"
            exit 1
          fi
          body="$(mktemp)"
          for url in https://hivecommons.dev/ https://hivecommons.dev/software-factory/; do
            status=$(curl --silent --show-error --fail --output "$body" "$url" || true)
            if [[ "$url" == https://hivecommons.dev/software-factory/ ]]; then
              sibling_bytes=$(wc -c < "$body")
              if (( sibling_bytes > sibling_budget )); then
                echo "::error::Live page $url returned HTTP 200 with a document over the allowance of the front door's first-load budget"
                continue
              fi
            fi
          done
  links:
    steps:
      - run: echo hi
`;

const SIBLING_WEIGHT_MODULE = "export const SIBLING_IFRAME_BUDGET_BYTES = 250000;\n";

test("fixture: a probe that derives the allowance from the weight module, guards the derivation and compares the body size passes", () => {
  assert.deepEqual(siblingBudgetProblems(SIBLING_CHECK_YAML, { weightModule: SIBLING_WEIGHT_MODULE }), []);
});

test("fixture: an absent availability job or run block is reported, not crashed on", () => {
  assert.deepEqual(siblingBudgetProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n", { weightModule: SIBLING_WEIGHT_MODULE }), ["links.yml has no availability job"]);
  const noRun = SIBLING_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  assert.deepEqual(siblingBudgetProblems(noRun, { weightModule: SIBLING_WEIGHT_MODULE }), ["availability job has no `run: |` script to check"], "a run-less job reports only the missing script");
});

test("fixture: a hardcoded allowance, an unguarded derivation or a missing size measurement is reported", () => {
  const hardcoded = siblingBudgetProblems(SIBLING_CHECK_YAML.replace(/sibling_budget="[^"]*"/, 'sibling_budget="250000"'), { weightModule: SIBLING_WEIGHT_MODULE });
  assert.deepEqual(hardcoded, ["the probe does not derive the software-factory size allowance from scripts/viewport-layout_weight.mjs (one definition with the viewport gate's budget; a copy hardcoded in the workflow rots)"], hardcoded.join("\n"));
  const unguarded = siblingBudgetProblems(SIBLING_CHECK_YAML.split("\n").filter((l) => !l.includes('-z "$sibling_budget"')).join("\n"), { weightModule: SIBLING_WEIGHT_MODULE });
  assert.deepEqual(unguarded, ['the probe does not fail when the allowance derivation comes up empty ([[ -z "$sibling_budget" ]]): a drifted pin would silently disable the size check'], unguarded.join("\n"));
  const unmeasured = siblingBudgetProblems(SIBLING_CHECK_YAML.replace('sibling_bytes=$(wc -c < "$body")', "sibling_bytes=0"), { weightModule: SIBLING_WEIGHT_MODULE });
  assert.deepEqual(unmeasured, ['the probe does not measure the fetched software-factory body\'s size (wc -c < "$body"): a sibling repo that grew the homepage\'s iframe passes every scheduled check green (#633)'], unmeasured.join("\n"));
});

test("fixture: a missing comparison, an unscoped one, a silent failure or a missing pin is reported", () => {
  const uncomparing = siblingBudgetProblems(SIBLING_CHECK_YAML.replace("if (( sibling_bytes > sibling_budget )); then", 'if [[ "$status" == 200 ]]; then'), { weightModule: SIBLING_WEIGHT_MODULE });
  assert.deepEqual(uncomparing, ["the probe never compares the software-factory document's size against the derived allowance ((( sibling_bytes > sibling_budget ))): the sibling's growth would pass unreported (#633)"], uncomparing.join("\n"));
  const unscoped = siblingBudgetProblems(SIBLING_CHECK_YAML.replace("if [[ \"$url\" == https://hivecommons.dev/software-factory/ ]]; then", 'if [[ "$url" == https://hivecommons.dev/ ]]; then'), { weightModule: SIBLING_WEIGHT_MODULE });
  assert.deepEqual(unscoped, ["the size comparison must be scoped to the software-factory probe (== https://hivecommons.dev/software-factory/), the one sibling document the front door embeds — benchmarks is linked, not embedded"], unscoped.join("\n"));
  const silent = siblingBudgetProblems(SIBLING_CHECK_YAML.split("\n").filter((l) => !l.includes("::error::")).join("\n"), { weightModule: SIBLING_WEIGHT_MODULE });
  assert.deepEqual(silent, ["the over-budget software-factory document is not reported with an error annotation naming the first-load budget: the growth would fail the job with no symptom to triage (#633)"], silent.join("\n"));
  const unpinned = siblingBudgetProblems(SIBLING_CHECK_YAML, { weightModule: "export const OTHER = 1;\n" });
  assert.deepEqual(unpinned, ["scripts/viewport-layout_weight.mjs no longer exports SIBLING_IFRAME_BUDGET_BYTES = <number>; the workflow derivation and this rule both need it"], unpinned.join("\n"));
});

const SIBLING_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage over HTTPS and also bounds the
software-factory document the homepage embeds against the front door's
first-load budget's pinned allowance.

## Likely causes and fixes

| Symptom | Cause | Action |
|---|---|---|
| 5xx | degradation | wait |
| The software-factory document exceeds its pinned size allowance | the sibling repo grew the homepage's iframe | triage in the sibling repo |
`;

test("fixture: a runbook that bounds the software-factory document in the intro and covers the symptom passes", () => {
  assert.deepEqual(runbookSiblingBudgetProblems(SIBLING_RUNBOOK), []);
  const noIntro = runbookSiblingBudgetProblems(SIBLING_RUNBOOK.replace(/ and also bounds the\nsoftware-factory document the homepage embeds against the front door's\nfirst-load budget's pinned allowance\./, "."));
  assert.deepEqual(noIntro, ["the runbook intro does not say the availability job also bounds the software-factory document's size against the front door's first-load budget (the #633 signal)"], noIntro.join("\n"));
  const noRow = runbookSiblingBudgetProblems(SIBLING_RUNBOOK.replace("| The software-factory document exceeds its pinned size allowance | the sibling repo grew the homepage's iframe | triage in the sibling repo |\n", ""));
  assert.deepEqual(noRow, ["runbooks/availability-failure.md has no triage row for the software-factory document exceeding its pinned size allowance (the probe now fails on it)"], noRow.join("\n"));
});

// --- the real workflow ---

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

test("links.yml availability probe requests a nonexistent path and requires its 404 mapping", () => {
  assert.deepEqual(
    notFoundProbeProblems(readFileSync(WORKFLOW, "utf8"), { checker: readFileSync(CHECKER, "utf8") }),
    [],
    "the availability probe in .github/workflows/links.yml never requests a nonexistent path: a build or serving change that stops routing unknown paths to the custom 404 page keeps every scheduled check green while visitors following a stale link or a typo get the generic platform error page with no path back to the site (#616)",
  );
});

test("runbooks/availability-failure.md says the job requests a nonexistent path and covers the broken-mapping symptom", () => {
  assert.deepEqual(runbookNotFoundProblems(readFileSync(RUNBOOK, "utf8")), []);
});

test("links.yml availability probe bounds the software-factory document against the pinned allowance", () => {
  assert.deepEqual(
    siblingBudgetProblems(readFileSync(WORKFLOW, "utf8"), {
      weightModule: readFileSync(join(ROOT, "scripts", "viewport-layout_weight.mjs"), "utf8"),
    }),
    [],
    "the availability probe in .github/workflows/links.yml does not bound the software-factory document's size: the sibling repo's no-pull-request deploy path can grow the front door's dominant first-load cost on the live domain while every check in this repository stays green (#633)",
  );
});

test("runbooks/availability-failure.md says the job bounds the software-factory document and covers the over-budget symptom", () => {
  assert.deepEqual(runbookSiblingBudgetProblems(readFileSync(RUNBOOK, "utf8")), []);
});

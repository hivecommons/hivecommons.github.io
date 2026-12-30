#!/usr/bin/env node
// Origin-level checks of the availability-probes gate: the insecure apex
// origin must redirect to https with Pages' "Enforce HTTPS" on (#502), every
// request is timed, failed against a bounded slow-origin
// threshold and reported when a retry masked a transient fault (#518), slower
// answers below that threshold warn and every run leaves a latency record
// (#636), and
// every shortcut redirect's destination — the external origin its
// meta-refresh sends visitors to — must answer one of the statuses its
// DEST_STATUS_ALLOW entry declares (#487), with the runbook covering each
// symptom; and the live agenda Google Doc behind /agenda/'s primary call to
// action — a content-page link, not a shortcut destination — must answer
// HTTP 200 with its title in its anonymous preview form (#642), with the
// runbook covering that symptom too. One of four files of the gate (split in
// #561 so concurrent PRs stop colliding on one file): the overview, the
// shared parsing helpers and the probe-list rules live in
// scripts/availability-probes.test.mjs, which this file imports. Each rule
// has a fixture self-test. Zero dependencies.
// Usage: node --test scripts/availability-probes*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { availabilityScript, isRedirectPage, ROOT, WORKFLOW, RUNBOOK } from "./availability-probes.test.mjs";

// --- HTTPS enforcement (#502) ------------------------------------------------

// Every URL the availability job probes is https, so nothing in the repository
// notices when the Pages "Enforce HTTPS" toggle is off and the insecure origin
// serves the site over plain HTTP to any visitor arriving on the insecure
// scheme — a repo-admin setting GitHub can also leave unset when the
// custom-domain certificate has problems (#496). The job must fetch the insecure apex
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

// --- the live agenda Google Doc (#642) ---------------------------------------

// The live agenda Google Doc a page links: the first docs.google.com
// document URL in its HTML (the id-bearing prefix; the /edit suffix and any
// sharing query are dropped), or null when the page links no Google Doc.
// The same derivation the availability job runs, so the two cannot drift.
export function agendaDocUrl(html) {
  const m = /https:\/\/docs\.google\.com\/document\/d\/([A-Za-z0-9_-]+)/.exec(html);
  return m ? m[0] : null;
}

// /agenda/ is a content page, not a shortcut redirect, so the destination
// probe above never requests the Google Doc its primary call to action
// sends visitors to: the doc's reachability was checked only by the weekly
// link check (a warning on PRs and pushes), a detection window of up to 7
// days for the page's primary button (#642). The job must therefore derive
// the doc URL from the committed agenda/index.html (the same anti-rot
// derivation as the body markers and the asset list), pin it — the
// DEST_STATUS_ALLOW contract: the pin, the page's link and the LIVE_DOC_URL
// pin in scripts/agenda-archive.test.mjs must move together, so a
// retargeted call to action fails the gate rather than silently retargeting
// the probe — and request the doc's /preview form, the form that serves the
// document to anonymous requests (/edit may route through sign-in),
// requiring HTTP 200 with the document's title in the body (a deleted doc
// or a nonexistent document id answers 404; a sharing change that still
// answers 200 serves a permission page without the title), counting the
// failure into the same summary so it reaches availability-alert unchanged.
export function liveDocProbeProblems(yaml, { agendaHtml } = {}) {
  const problems = [];
  if (!/^\s{2}availability:\s*$/m.test(yaml)) return ["links.yml has no availability job"];
  const script = availabilityScript(yaml);
  if (!script) return ["availability job has no `run: |` script to check"];
  const lines = script.split("\n");
  // Backslash continuations joined so the multi-line curl over the doc's
  // preview form is one line.
  const joined = script.replace(/\\\r?\n/g, " ").split("\n");
  if (!lines.some((l) => /grep|sed/.test(l) && l.includes("agenda/index.html"))) {
    problems.push("the probe does not derive the live agenda doc URL from the committed agenda/index.html: a hardcoded URL rots when the call to action is retargeted (#642)");
  }
  if (!lines.some((l) => l.includes("-z") && l.includes('"$agenda_doc_url"'))) {
    problems.push('the live-doc probe has no empty-derivation guard ([[ -z "$agenda_doc_url" ]]): with the call to action gone from agenda/index.html it would pass vacuously (#642)');
  }
  const pinned = /^\s*LIVEDOC_URL="(https:\/\/docs\.google\.com\/document\/d\/[A-Za-z0-9_-]+)"$/m.exec(script);
  if (!pinned) {
    problems.push('the probe declares no LIVEDOC_URL pin: retargeting the call to action on agenda/index.html would silently retarget the probe instead of failing for a deliberate pin update (#642)');
  }
  if (!lines.some((l) => l.includes('"$agenda_doc_url"') && l.includes("!=") && l.includes('"$LIVEDOC_URL"'))) {
    problems.push('the probe does not cross-check the derived doc URL against the LIVEDOC_URL pin ([ "$agenda_doc_url" != "$LIVEDOC_URL" ]): a page whose link drifted from the pin would be probed anyway (#642)');
  }
  if (!joined.some((l) => l.includes("curl") && l.includes("/preview"))) {
    problems.push("the probe never curls the live agenda doc's /preview form (the form that serves the document to anonymous requests; /edit may route through sign-in) (#642)");
  }
  if (!lines.some((l) => l.includes("::error::") && /live agenda doc/i.test(l) && l.includes("expected 200"))) {
    problems.push("the probe does not fail the live agenda doc on a non-200 answer: a deleted or unshared doc (a 404 from the preview form) would pass silently (#642)");
  }
  if (!/^\s*LIVEDOC_TITLE_MARKER="[^"]+"/m.test(script)) {
    problems.push('the probe declares no LIVEDOC_TITLE_MARKER: a sharing change that answers 200 with a permission page would pass — the title is the only content signal (#642)');
  }
  if (!lines.some((l) => l.includes("grep -qF") && l.includes('"$LIVEDOC_TITLE_MARKER"') && l.includes('"$body"'))) {
    problems.push('the probe does not require the fetched live-doc body to carry the title marker (grep -qF "$LIVEDOC_TITLE_MARKER" "$body"): a permission page served with 200 would pass (#642)');
  }
  if (!lines.some((l) => l.includes("::error::") && l.includes("$LIVEDOC_TITLE_MARKER"))) {
    problems.push("the probe reports no wrong-content live-doc errors: a 200 permission page would fail only the job's exit code with no symptom to triage (#642)");
  }
  if (!/notfound_probed \+ livedoc_probed/.test(script)) {
    problems.push("the final failure summary does not count the live agenda doc alongside the other probes (#642)");
  }
  if (agendaHtml !== undefined) {
    const linked = agendaDocUrl(agendaHtml);
    if (!linked) {
      problems.push("agenda/index.html links no Google Doc: /agenda/'s primary call to action must link the live agenda doc (#642)");
    } else if (pinned && pinned[1] !== linked) {
      problems.push(`agenda/index.html links ${linked} but the availability job pins ${pinned[1]}: retargeting the live agenda doc must update the link, the LIVEDOC_URL pin and the LIVE_DOC_URL pin in scripts/agenda-archive.test.mjs together (#642)`);
    }
  }
  return problems;
}

// The probe can now fail on the live agenda doc; the runbook intro must say
// the job probes it, and its triage table must cover the symptom, pointing
// at the Google Doc rather than this repo's Pages deploy.
export function runbookLiveDocProblems(markdown) {
  const problems = [];
  const intro = markdown.split(/^## /m)[0];
  if (!/live agenda doc/i.test(intro)) {
    problems.push("the runbook intro does not say the availability job also probes the live agenda doc behind /agenda/'s primary call to action (the #642 signal)");
  }
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /live agenda doc/i.test(l) && /deleted|unshared|sharing|renamed|moved/i.test(l))) {
    problems.push("runbooks/availability-failure.md has no triage row for the live agenda doc failing (the probe now fails on it)");
  }
  return problems;
}

const LIVEDOC_CHECK_YAML = `name: x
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
          err="$(mktemp)"
          failed=0
          LIVEDOC_URL="https://docs.google.com/document/d/fixture-doc-id-000"
          LIVEDOC_TITLE_MARKER="Fixture Meeting Notes"
          livedoc_probed=0
          agenda_doc_url="$(grep -Eo 'https://docs\\.google\\.com/document/d/[A-Za-z0-9_-]+' agenda/index.html | head -n 1 || true)"
          if [[ -z "$agenda_doc_url" ]]; then
            echo "::error::agenda/index.html links no Google Doc"
            failed=$((failed + 1))
          elif [[ "$agenda_doc_url" != "$LIVEDOC_URL" ]]; then
            echo "::error::agenda/index.html links $agenda_doc_url, not the pinned $LIVEDOC_URL"
            failed=$((failed + 1))
          else
            livedoc_probed=$((livedoc_probed + 1))
            status_time=$(curl --silent --show-error --fail --output "$body" \\
              --write-out '%{http_code} %{time_total}' --connect-timeout 10 --max-time 30 \\
              --retry 2 --retry-delay 5 "$agenda_doc_url/preview" 2>"$err" || true)
            status="\${status_time%% *}"
            if [[ "$status" != 200 ]]; then
              echo "::error::Live agenda doc $agenda_doc_url/preview returned HTTP $status (expected 200)"
              failed=$((failed + 1))
            elif ! grep -qF "$LIVEDOC_TITLE_MARKER" "$body"; then
              echo "::error::Live agenda doc $agenda_doc_url/preview returned HTTP 200 without the title marker $LIVEDOC_TITLE_MARKER"
              failed=$((failed + 1))
            fi
          fi
          echo "$failed of $((redirect_probed + notfound_probed + livedoc_probed)) probed"
  links:
    steps:
      - run: for url in https://example.com/; do echo "$url"; done
`;

const FIXTURE_AGENDA_HTML = '<a class="btn btn-primary" href="https://docs.google.com/document/d/fixture-doc-id-000/edit?usp=sharing">Edit the live agenda</a>';

test("fixture: agendaDocUrl reads the doc URL from a page's link, dropping the edit suffix and query", () => {
  assert.equal(agendaDocUrl(FIXTURE_AGENDA_HTML), "https://docs.google.com/document/d/fixture-doc-id-000");
  assert.equal(agendaDocUrl('<a href="https://docs.google.com/document/d/another-id/edit">doc</a>'), "https://docs.google.com/document/d/another-id");
  assert.equal(agendaDocUrl('<a href="https://example.com/">no doc</a>'), null);
});

test("fixture: a probe that derives, pins, cross-checks, previews and title-checks the doc passes", () => {
  assert.deepEqual(liveDocProbeProblems(LIVEDOC_CHECK_YAML, { agendaHtml: FIXTURE_AGENDA_HTML }), []);
});

test("fixture: an absent availability job or run block is reported, not crashed on", () => {
  assert.deepEqual(liveDocProbeProblems("name: x\njobs:\n  links:\n    steps:\n      - run: echo hi\n"), ["links.yml has no availability job"]);
  const noRun = LIVEDOC_CHECK_YAML.replace(/      - name: Check live Pages availability[\s\S]*?^  links:/m, "  links:");
  assert.deepEqual(liveDocProbeProblems(noRun), ["availability job has no `run: |` script to check"]);
});

test("fixture: a hardcoded URL, a dropped empty-derivation guard or a missing pin is reported", () => {
  const hardcoded = liveDocProbeProblems(LIVEDOC_CHECK_YAML.replace("agenda/index.html", "https://docs.google.com/document/d/fixture-doc-id-000"), { agendaHtml: FIXTURE_AGENDA_HTML });
  assert.deepEqual(hardcoded, ["the probe does not derive the live agenda doc URL from the committed agenda/index.html: a hardcoded URL rots when the call to action is retargeted (#642)"], hardcoded.join("\n"));
  const unguarded = liveDocProbeProblems(LIVEDOC_CHECK_YAML.replace('if [[ -z "$agenda_doc_url" ]]; then', "if false; then"), { agendaHtml: FIXTURE_AGENDA_HTML });
  assert.deepEqual(unguarded, ['the live-doc probe has no empty-derivation guard ([[ -z "$agenda_doc_url" ]]): with the call to action gone from agenda/index.html it would pass vacuously (#642)'], unguarded.join("\n"));
  const unpinned = liveDocProbeProblems(LIVEDOC_CHECK_YAML.replace('LIVEDOC_URL="https://docs.google.com/document/d/fixture-doc-id-000"', 'OTHER="x"'), { agendaHtml: FIXTURE_AGENDA_HTML });
  assert.deepEqual(unpinned, ["the probe declares no LIVEDOC_URL pin: retargeting the call to action on agenda/index.html would silently retarget the probe instead of failing for a deliberate pin update (#642)"], unpinned.join("\n"));
});

test("fixture: a dropped pin cross-check or a preview curl retargeted to /edit is reported", () => {
  const noCross = liveDocProbeProblems(LIVEDOC_CHECK_YAML.replace('elif [[ "$agenda_doc_url" != "$LIVEDOC_URL" ]]; then', "elif false; then"), { agendaHtml: FIXTURE_AGENDA_HTML });
  assert.deepEqual(noCross, ['the probe does not cross-check the derived doc URL against the LIVEDOC_URL pin ([ "$agenda_doc_url" != "$LIVEDOC_URL" ]): a page whose link drifted from the pin would be probed anyway (#642)'], noCross.join("\n"));
  const noPreview = liveDocProbeProblems(LIVEDOC_CHECK_YAML.replaceAll('"$agenda_doc_url/preview"', '"$agenda_doc_url/edit"'), { agendaHtml: FIXTURE_AGENDA_HTML });
  assert.deepEqual(noPreview, ["the probe never curls the live agenda doc's /preview form (the form that serves the document to anonymous requests; /edit may route through sign-in) (#642)"], noPreview.join("\n"));
});

test("fixture: a silent status failure, a missing marker or an unapplied marker is reported", () => {
  const silentStatus = liveDocProbeProblems(LIVEDOC_CHECK_YAML.split("\n").filter((l) => !l.includes("(expected 200)")).join("\n"), { agendaHtml: FIXTURE_AGENDA_HTML });
  assert.deepEqual(silentStatus, ["the probe does not fail the live agenda doc on a non-200 answer: a deleted or unshared doc (a 404 from the preview form) would pass silently (#642)"], silentStatus.join("\n"));
  const unmarked = liveDocProbeProblems(LIVEDOC_CHECK_YAML.replace('LIVEDOC_TITLE_MARKER="Fixture Meeting Notes"', "LIVEDOC_TITLE_MARKER="), { agendaHtml: FIXTURE_AGENDA_HTML });
  assert.deepEqual(unmarked, ['the probe declares no LIVEDOC_TITLE_MARKER: a sharing change that answers 200 with a permission page would pass — the title is the only content signal (#642)'], unmarked.join("\n"));
  const unapplied = liveDocProbeProblems(LIVEDOC_CHECK_YAML.replace('elif ! grep -qF "$LIVEDOC_TITLE_MARKER" "$body"; then', "elif false; then"), { agendaHtml: FIXTURE_AGENDA_HTML });
  assert.deepEqual(unapplied, ['the probe does not require the fetched live-doc body to carry the title marker (grep -qF "$LIVEDOC_TITLE_MARKER" "$body"): a permission page served with 200 would pass (#642)'], unapplied.join("\n"));
});

test("fixture: a silent wrong-content failure or a summary that drops the doc is reported", () => {
  const silentMarker = liveDocProbeProblems(LIVEDOC_CHECK_YAML.split("\n").filter((l) => !l.includes("without the title marker")).join("\n"), { agendaHtml: FIXTURE_AGENDA_HTML });
  assert.deepEqual(silentMarker, ["the probe reports no wrong-content live-doc errors: a 200 permission page would fail only the job's exit code with no symptom to triage (#642)"], silentMarker.join("\n"));
  const noSummary = liveDocProbeProblems(LIVEDOC_CHECK_YAML.replace("notfound_probed + livedoc_probed", "notfound_probed"), { agendaHtml: FIXTURE_AGENDA_HTML });
  assert.deepEqual(noSummary, ["the final failure summary does not count the live agenda doc alongside the other probes (#642)"], noSummary.join("\n"));
});

test("fixture: a page that links no doc, or links a doc the pin does not name, is reported", () => {
  const noLink = liveDocProbeProblems(LIVEDOC_CHECK_YAML, { agendaHtml: '<a href="https://example.com/">no doc</a>' });
  assert.deepEqual(noLink, ["agenda/index.html links no Google Doc: /agenda/'s primary call to action must link the live agenda doc (#642)"], noLink.join("\n"));
  const retargeted = liveDocProbeProblems(LIVEDOC_CHECK_YAML, { agendaHtml: '<a href="https://docs.google.com/document/d/a-different-doc-id/edit">doc</a>' });
  assert.deepEqual(retargeted, ["agenda/index.html links https://docs.google.com/document/d/a-different-doc-id but the availability job pins https://docs.google.com/document/d/fixture-doc-id-000: retargeting the live agenda doc must update the link, the LIVEDOC_URL pin and the LIVE_DOC_URL pin in scripts/agenda-archive.test.mjs together (#642)"], retargeted.join("\n"));
});

const LIVEDOC_RUNBOOK = `# Runbook: probe failing

The job requests the live homepage over HTTPS and also probes the live agenda doc —
the Google Doc behind the /agenda/ page's primary call to action — in its anonymous
preview form, failing unless it answers HTTP 200 with the document's title.

## Likely causes and fixes

| Symptom | Cause | Action |
|---|---|---|
| 5xx | degradation | wait |
| The live agenda doc fails: the doc behind the call to action was deleted, unshared or renamed | the Google Doc moved or its sharing changed | fix the doc or update the link and pins together |
`;

test("fixture: a runbook that mentions the live agenda doc in the intro and covers the symptom passes", () => {
  assert.deepEqual(runbookLiveDocProblems(LIVEDOC_RUNBOOK), []);
  const noIntro = runbookLiveDocProblems(LIVEDOC_RUNBOOK.replace(/ and also probes[\s\S]*?document's title\./, "."));
  assert.deepEqual(noIntro, ["the runbook intro does not say the availability job also probes the live agenda doc behind /agenda/'s primary call to action (the #642 signal)"], noIntro.join("\n"));
  const noRow = runbookLiveDocProblems(LIVEDOC_RUNBOOK.replace("| The live agenda doc fails: the doc behind the call to action was deleted, unshared or renamed | the Google Doc moved or its sharing changed | fix the doc or update the link and pins together |\n", ""));
  assert.deepEqual(noRow, ["runbooks/availability-failure.md has no triage row for the live agenda doc failing (the probe now fails on it)"], noRow.join("\n"));
});

// --- the real workflow ---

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

test("links.yml availability probe checks the live agenda Google Doc behind /agenda/'s primary call to action", () => {
  assert.deepEqual(
    liveDocProbeProblems(readFileSync(WORKFLOW, "utf8"), {
      agendaHtml: readFileSync(join(ROOT, "agenda", "index.html"), "utf8"),
    }),
    [],
    "the availability probe in .github/workflows/links.yml no longer checks the live agenda Google Doc: /agenda/ is a content page, so the destination probe never reaches the doc its primary call to action sends visitors to, and a deleted, unshared or moved doc keeps every 6-hourly check green for up to a week while the page's primary button 404s for every visitor (#642)",
  );
});

test("runbooks/availability-failure.md says the job probes the live agenda doc and covers the failing-doc symptom", () => {
  assert.deepEqual(runbookLiveDocProblems(readFileSync(RUNBOOK, "utf8")), []);
});

// --- sub-threshold latency and the retained record (#636) ---------------------

// Below the SLOW_SECONDS cliff a duration was only a log line, so an origin
// degrading from 0.4s to 8s left no signal on any green run. These tests run
// the probe step's real script against a stub curl rather than matching its
// text, because what matters is the arithmetic and the exit code.

// The probe step's own `run: |` script. availabilityScript runs on into the
// job's later steps, which bash cannot execute.
function probeStepScript(yaml) {
  const m = /^      - name: Check live Pages availability\n[\s\S]*?^        run: \|\n((?:          .*\n|[ \t]*\n)+)/m.exec(yaml);
  assert.ok(m, "links.yml has no `Check live Pages availability` step with a run block");
  return m[1].replace(/^ {10}/gm, "");
}

// Answers every request as a healthy site would, in 0.4s, except the URLs
// STUB_ANSWERS overrides with "<url> <status> <seconds>" lines.
const STUB_CURL = `#!/usr/bin/env bash
url="\${!#}"
while (( $# )); do [[ "$1" == --output ]] && out="$2"; shift; done
status=200 seconds=0.400000
cp index.html "$out"
case "$url" in
  */404-probe-nonexistent/) status=404; cp 404.html "$out" ;;
  */news/feed.xml) cp news/feed.xml "$out" ;;
  https://docs.google.com/document/*) printf 'Hive Commons Community Meeting Information, Agenda, and Notes' > "$out" ;;
  http://*) status=301; printf 'Location: https://hivecommons.dev/\\r\\n' > "$out" ;;
esac
while read -r u st se; do
  if [[ "$u" == "$url" ]]; then status="$st" seconds="$se"; fi
done <<< "$STUB_ANSWERS"
printf '%s %s' "$status" "$seconds"
`;

function runProbe(answers = {}, { summaryPath, cwd = ROOT } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "probe-latency-"));
  try {
    writeFileSync(join(dir, "curl"), STUB_CURL, { mode: 0o755 });
    const summary = join(dir, "summary.md");
    const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", probeStepScript(readFileSync(WORKFLOW, "utf8"))], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: dir + delimiter + process.env.PATH,
        RUNNER_TEMP: dir,
        GITHUB_STEP_SUMMARY: summaryPath ?? summary,
        STUB_ANSWERS: Object.entries(answers).map(([url, a]) => `${url} ${a}`).join("\n"),
      },
    });
    return {
      code: run.status,
      out: run.stdout + run.stderr,
      summary: existsSync(summary) ? readFileSync(summary, "utf8") : "",
      record: JSON.parse(readFileSync(join(dir, "probe-latency.json"), "utf8")),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const NEWS = "https://hivecommons.dev/news/";
const STYLE = "https://hivecommons.dev/style.css";
const AGENDA_DOC = "https://docs.google.com/document/d/1eVJnPR4zua5ZhOqg-vVT-ndBpwXbPOdXar7AZqlqky0";

test("probe run: a healthy origin passes without warnings and still leaves its latency record", () => {
  const { code, out, summary, record } = runProbe();
  assert.equal(code, 0, out);
  assert.doesNotMatch(out, /::(warning|error)::/);
  assert.equal(record.failed, 0);
  assert.equal(record.passed, record.probed);
  assert.equal(record.median_seconds, 0.4);
  assert.match(record.probed_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.ok(record.samples.some((s) => s.url === NEWS) && record.samples.some((s) => s.url === STYLE));
  assert.ok(record.samples.every((s) => s.url.startsWith("https://hivecommons.dev/")), "external latency is not this origin's");
  assert.match(summary, new RegExp(`Passed \\| ${record.probed} of ${record.probed} `));
  assert.match(summary, /Median same-origin response \| 0\.4s /);
});

test("probe run: a page or asset at 3s or more warns, stays green and is named as the slowest", () => {
  const { code, out, summary, record } = runProbe({ [NEWS]: "200 8.250000", [STYLE]: "200 3.000000", "https://hivecommons.dev/talks/": "200 2.999000" });
  assert.equal(code, 0, out);
  assert.match(out, /::warning::Live page https:\/\/hivecommons\.dev\/news\/ answered HTTP 200 in 8\.250000s/);
  assert.match(out, /::warning::Live asset https:\/\/hivecommons\.dev\/style\.css answered HTTP 200 in 3\.000000s/);
  assert.equal(out.match(/::warning::/g).length, 2, out);
  assert.equal(record.slowest_url, NEWS);
  assert.equal(record.max_seconds, 8.25);
  assert.match(summary, /Slowest same-origin response \| 8\.25s https:\/\/hivecommons\.dev\/news\/ /);
});

test("probe run: a red run keeps its record, and a non-200 answer does not count as a latency", () => {
  const { code, out, summary, record } = runProbe({ [NEWS]: "200 12.000000", [STYLE]: "000 30.000000" });
  assert.equal(code, 1, out);
  assert.match(out, /::error::Live page https:\/\/hivecommons\.dev\/news\/ answered HTTP 200 in 12\.000000s/);
  assert.doesNotMatch(out, /::warning::/, "a failed URL is reported once, as an error");
  assert.equal(record.failed, 2);
  assert.equal(record.max_seconds, 12);
  assert.equal(record.timed, record.samples.length - 1);
  assert.match(summary, new RegExp(`Passed \\| ${record.probed - 2} of ${record.probed} `));
});

test("probe run: a failing live agenda doc is counted in the record's probed total, matching the error line", () => {
  const { code, out, summary, record } = runProbe({ [`${AGENDA_DOC}/preview`]: "404 0.400000" });
  const total = Number(/::error::\d+ of (\d+) probed pages/.exec(out)?.[1]);
  assert.equal(code, 1, out);
  assert.ok(total > 0, out);
  assert.equal(record.failed, 1);
  assert.equal(record.probed, total);
  assert.equal(record.passed, total - 1);
  assert.match(summary, new RegExp(`Passed \\| ${total - 1} of ${total} `));
});

// The failures that request nothing (#658): each is a configuration check, so
// the record must count it in the probed total rather than charge it to a URL.
function runProbeInScratchTree(mutate) {
  const tree = mkdtempSync(join(tmpdir(), "probe-tree-"));
  try {
    cpSync(ROOT, tree, { recursive: true, filter: (src) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(src) });
    mutate(tree);
    return runProbe({}, { cwd: tree });
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

for (const [name, mutate] of [
  ["a pinned agenda doc id mismatch", (t) => {
    const f = join(t, "agenda/index.html");
    writeFileSync(f, readFileSync(f, "utf8").split(AGENDA_DOC).join(AGENDA_DOC.slice(0, -1) + "x"));
  }],
  ["an agenda page linking no Google Doc", (t) => {
    const f = join(t, "agenda/index.html");
    writeFileSync(f, readFileSync(f, "utf8").replace(/https:\/\/docs\.google\.com\/document\/d\/[A-Za-z0-9_-]+/g, "https://example.invalid/"));
  }],
  ["a redirect page with no extractable refresh URL", (t) => {
    const f = join(t, "meet/index.html");
    writeFileSync(f, readFileSync(f, "utf8").replace(/(http-equiv="refresh" content=)"[^"]*"/, '$1"5"'));
  }],
]) {
  test(`probe run: ${name} requests nothing and is still counted in the probed total (#658)`, () => {
    const { code, out, summary, record } = runProbeInScratchTree(mutate);
    const total = Number(/::error::\d+ of (\d+) probed pages/.exec(out)?.[1]);
    assert.equal(code, 1, out);
    assert.equal(record.failed, 1);
    assert.equal(record.probed, total);
    assert.equal(record.passed, total - 1);
    assert.equal(record.timed, record.samples.length, "every probed URL answered 200");
    assert.match(summary, new RegExp(`Passed \\| ${total - 1} of ${total} `));
  });
}

test("probe run: a latency record that cannot be written warns instead of failing a healthy probe", () => {
  const { code, out } = runProbe({}, { summaryPath: "/nonexistent/summary.md" });
  assert.equal(code, 0, out);
  assert.match(out, /::warning::Could not write the probe's latency record/);
});

test("links.yml keeps the latency record as an artifact on red runs too, with explicit retention, and never fails the probe over it", () => {
  const step = /^      - name: Keep the probe's latency record\n([\s\S]*?)(?=^      - )/m.exec(readFileSync(WORKFLOW, "utf8"))?.[1] ?? "";
  assert.match(step, /uses: actions\/upload-artifact@/);
  assert.match(step, /^        if: always\(\)$/m);
  assert.match(step, /^        continue-on-error: true$/m);
  assert.match(step, /^          path: \$\{\{ runner\.temp \}\}\/probe-latency\.json$/m);
  assert.match(step, /^          retention-days: [1-9]\d*$/m);
});

test("runbooks/availability-failure.md tells the on-call reader where the latency record is", () => {
  const markdown = readFileSync(RUNBOOK, "utf8");
  assert.match(markdown, /job summary/);
  assert.match(markdown, /gh run download .*probe-latency/);
});

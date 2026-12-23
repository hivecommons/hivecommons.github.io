#!/usr/bin/env node
// Response-body checks of the availability-probes gate (#439): a 200 is not
// proof the right bytes were served — a parked domain or a placeholder page
// answers 200 too — so the probe must keep each fetched body and fail on
// wrong content, and the runbook's triage table must cover the symptom. One
// of four files of the gate (split in #561 so concurrent PRs stop colliding
// on one file): the overview, the shared parsing helpers and the probe-list
// rules live in scripts/availability-probes.test.mjs, which this file
// imports. Each rule has a fixture self-test. Zero dependencies.
// Usage: node --test scripts/availability-probes*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { availabilityScript, ROOT, WORKFLOW, CHECKER, RUNBOOK } from "./availability-probes.test.mjs";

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

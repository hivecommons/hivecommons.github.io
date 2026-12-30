#!/usr/bin/env node
// Static gate over the workflow-embedded bash that runs only when something is
// already broken (#457): the `availability-alert` and `weekly-alert` jobs in
// .github/workflows/links.yml, the push-to-main `main-alert` /
// `main-recovered` pair beside them and its `fossa-alert` / `fossa-recovered`
// twin in .github/workflows/fossa.yml (#628), the `analysis-alert` / `analysis-recovered`
// pair in .github/workflows/scorecard.yml, the `refresh-alert` /
// `refresh-recovered` pair in .github/workflows/news.yml, the
// `close-linked-issues-alert` / `close-linked-issues-recovered` pair in
// .github/workflows/close-linked-issues.yml and the `rerun-alert` /
// `rerun-recovered` pair in .github/workflows/ci-rerun-request.yml (#678) —
// a red scheduled run is emailed
// only to whoever last edited the cron, a red close-linked-issues run is
// attached to an already-merged PR, and a red ci-rerun-request run is attached
// to the hive's dispatch event, so the tracking issue those jobs open or
// comment on is
// the only reliable outage signal — and the FOSSA policy-test fallback in
// .github/workflows/fossa.yml (the `fossa test` re-run without --diff for a
// base revision that was never scanned). None of that bash executes in a green
// CI run: the alert jobs are gated `if: failure() && ...` inside an
// already-failing scheduled run, and the fallback only on a PR whose diff test
// failed, so a quoting slip in the `--search` argument, a typo in the `--jq`
// filter, a renamed variable or a plain syntax error in it fails nothing until
// the next outage — the exact moment the alert path is needed. Every other
// workflow-embedded script is held to a higher standard (availability-probes
// .test.mjs pins the sibling `availability` probe line by line; the shell gates
// under scripts/ each carry a self-test); these blocks escaped that regime only
// because their logic lives inside YAML. This gate:
// - extracts every `run: |` block from every workflow under .github/workflows/
//   and hands each to `bash -n`, so an edit-time syntax slip in any block —
//   not just the alert ones — fails the `test` job on the PR that made it;
// - pipes the same blocks through shellcheck (#468) for the semantic slips
//   bash -n accepts; skipped when shellcheck is not installed, except in CI;
// - pins each alert job's contract: `if: failure() && github.event_name ==
//   'schedule'` (plus its own cron for weekly-alert), its `needs:` list,
//   `permissions: issues: write`, gh authenticating as the job's own token,
//   and both branches — comment on the open tracking issue, create it when
//   none exists, found through the quoted `--search` and exact-title `--jq`
//   match, where a slip comments on the wrong issue or finds none. The
//   event-name guard is what the `event` option pins: 'push' for the
//   push-to-main pairs (#628), and `event: null` for a
//   single-trigger workflow whose every failing run is the automation failing
//   (close-linked-issues.yml runs only on pull_request closed), which instead
//   pins a same-repo guard (`notFork`) because a fork's pull_request token is
//   read-only and the alert could not write the tracking issue there — and
//   ci-rerun-request.yml, whose repository_dispatch trigger needs no event or
//   fork guard (a dispatch run always runs on the default branch with a
//   writable token) but whose watched job is skipped when the repository
//   variable HIVE_CI_RERUN_REQUEST is 'off', so its pair is pinned to carry
//   the `vars.HIVE_CI_RERUN_REQUEST != 'off'` guard (#678): success() is true
//   for a skipped needed job, so without it a dispatch while the automation is
//   turned off would read as a recovery;
// - pins each recovery job's contract (#485): `if: success() &&
//   github.event_name == 'schedule'` (plus its own cron for weekly-recovered),
//   its `needs:` list mirroring the alert's, and the close — comment the
//   recovering run on the open tracking issue and close it, a no-op when none
//   is open, found through the same quoted `--search` and exact-title `--jq`
//   match, so the outage signal actually clears when a run goes green. The
//   PR-driven shape also pins `merged` — the watched job is skipped when a PR
//   closes without merging, and a skipped run is not a recovery — and the same
//   `notFork` guard;
// - pins the FOSSA fallback's contract: `set +e` before the diff test (GitHub
//   runs bash with -e, so without it the failing diff test ends the step
//   before the fallback can inspect its output), the diff test against
//   "$FOSSA_BASE_SHA" with stderr captured into the grepped output, the exact
//   `grep -q 'was not found'` trigger, a fallback re-run of `fossa test`
//   without --diff, and a final `exit "$rc"` so any other failure — a real
//   policy violation — still fails the job.
// The `node --test scripts/*.test.mjs` glob picks this file up automatically.
// Each rule has a fixture self-test. Zero dependencies beyond the bash every
// shell gate already uses and, for that one check, shellcheck.
// Usage: node --test scripts/workflow-run-blocks.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { evalCondition } from "./actions-if.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const WORKFLOWS_DIR = join(ROOT, ".github", "workflows");

// --- parsing ---------------------------------------------------------------

// The `jobs:` block split into { name, body } entries, each body the text
// indented under the job name. Kept local rather than imported from another
// *.test.mjs (which would register that file's tests a second time), the same
// tradeoff availability-probes.test.mjs makes.
export function workflowJobs(yaml) {
  const jobs = /^jobs:\s*$([\s\S]*)/m.exec(yaml);
  if (!jobs) return [];
  const out = [];
  for (const m of jobs[1].matchAll(/^\s{2}([A-Za-z0-9_-]+):\s*$([\s\S]*?)(?=^\s{2}[A-Za-z0-9_-]+:\s*$|(?![\s\S]))/gm)) {
    out.push({ name: m[1], body: m[2] });
  }
  return out;
}

// Every `run: |` (or folded `run: >`) block scalar in a workflow: the job it
// belongs to, the step's declared `shell:` (GitHub's default is bash) and the
// block's text with the YAML indent stripped and blank lines dropped — the
// same normalization availability-probes.test.mjs applies. A step key may sit
// on its `- ` item line or indented under it (ci-wiring.test.mjs's runCommands
// accepts both shapes); single-line `run:` values are not extracted: they can
// carry `${{ }}` expressions GitHub interpolates before bash parses the
// script, which bash -n would judge as a template, not the bash that runs.
export function runBlockEntries(yaml) {
  const out = [];
  for (const job of workflowJobs(yaml)) {
    for (const step of job.body.split(/^(?=\s+-\s)/m).filter((chunk) => /^\s+-\s/.test(chunk))) {
      for (const m of step.matchAll(/^[ \t]*(?:-[ \t]+)?run:[ \t]*[|>][^\n]*\n/gm)) {
        const block = /^((?:[ \t]*\r?\n|[ \t]+\S.*\r?\n?)*)/.exec(step.slice(m.index + m[0].length))[1];
        const lines = block.split(/\r?\n/).filter((l) => l.trim());
        if (!lines.length) continue;
        const indent = Math.min(...lines.map((l) => /^\s*/.exec(l)[0].length));
        const shellMatch = /^[ \t]*(?:-[ \t]+)?shell:[ \t]*([^\s#]+)/m.exec(step);
        out.push({
          job: job.name,
          shell: shellMatch ? shellMatch[1] : "bash",
          script: lines.map((l) => l.slice(indent)).join("\n") + "\n",
        });
      }
    }
  }
  return out;
}

// --- rules -----------------------------------------------------------------

// `bash -n` on a script: null when bash parses it, else bash's first
// complaint. GitHub's default job shell is bash, so this is the parser the
// runner would apply when the block actually runs.
export function bashParseError(script) {
  const run = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
  return run.status === 0 ? null : run.stderr.trim().split("\n")[0];
}

// shellcheck on a script: null when clean, else its findings (or why it could
// not run). --shell=bash because a run block has no shebang to declare it.
export function shellcheckFindings(script, spawn = spawnSync) {
  const run = spawn("shellcheck", ["--shell=bash", "--format=gcc", "-"], { input: script, encoding: "utf8" });
  return run.status === 0 ? null : (run.stdout || run.stderr || String(run.error)).trim();
}

// Every bash `run: |` block in every workflow must satisfy the checker: bash -n
// by default, or shellcheckFindings with its `tool` name. A step declaring a
// non-bash `shell:` is skipped: bash -n would misparse it, not check it. A
// workflow set with no bash block at all is reported, not passed vacuously.
export function bashSyntaxProblems(workflows, parseError = bashParseError, tool = "bash -n") {
  const problems = [];
  let checked = 0;
  for (const { file, yaml } of workflows) {
    for (const entry of runBlockEntries(yaml)) {
      if (!entry.shell.startsWith("bash")) continue;
      checked++;
      const error = parseError(entry.script);
      if (error) problems.push(`${file}: the \`${entry.job}\` job's run block fails ${tool} (${error})`);
    }
  }
  if (!checked) problems.push(`no bash \`run: |\` block found in any workflow: the ${tool} check is vacuous`);
  return problems;
}

// The outage-alert contract (#457). An alert job is the only reliable signal
// that a scheduled run failed, so it must fire exactly when a watched job
// failed inside a scheduled run (never on a contributor's red PR, which must
// not file issues), need exactly the jobs whose failure it reports, hold
// `issues: write` and authenticate gh with the job's own token, and keep both
// branches: comment on the already-open tracking issue, create it when none
// exists, found through the quoted `--search` and the exact-title `--jq` match
// (a slip in either comments on the wrong issue or finds none). `event`
// (default 'schedule') is the event-name guard; `event: null` is the
// single-trigger shape (#519): close-linked-issues.yml runs only on
// pull_request closed, so every failing run of it is the automation failing
// and there is no contributor-run shape to exclude — but a fork's
// pull_request token is read-only, so `notFork` pins the same-repo guard
// instead: without it the alert could not write the tracking issue on a fork
// run and would only add a second red job to a run that is red already.
export function alertJobProblems(yaml, { job, needs, cron, event = "schedule", notFork = false }) {
  const problems = [];
  const found = workflowJobs(yaml).find((j) => j.name === job);
  if (!found) return [`links.yml has no \`${job}\` job`];
  const body = found.body;

  const condMatch = /^\s{4}if:[ \t]*(.+)$/m.exec(body);
  const cond = condMatch ? condMatch[1].trim() : "";
  if (!cond.includes("failure()")) {
    problems.push(`\`${job}\`: its \`if:\` must include failure() — the job exists to report a failed run`);
  }
  if (event && !cond.includes(`github.event_name == '${event}'`)) {
    problems.push(`\`${job}\`: its \`if:\` must include github.event_name == '${event}' — a red pull request must not file issues`);
  }
  if (notFork && !cond.includes("github.event.pull_request.head.repo.fork == false")) {
    problems.push(`\`${job}\`: its \`if:\` must include github.event.pull_request.head.repo.fork == false — a fork's pull_request run holds a read-only token, so the alert could not open or comment on the tracking issue there and would only add a second red job to a run that is red already`);
  }
  if (cron) {
    if (!cond.includes(`github.event.schedule == '${cron}'`)) {
      problems.push(`\`${job}\`: its \`if:\` must include github.event.schedule == '${cron}' — only that scheduled run reports through this job`);
    }
  }

  const needsMatch = /^\s{4}needs:[ \t]*\[([^\]]*)\]/m.exec(body);
  const declared = needsMatch ? needsMatch[1].split(",").map((s) => s.trim()).filter(Boolean).sort() : [];
  if (JSON.stringify(declared) !== JSON.stringify([...needs].sort())) {
    problems.push(`\`${job}\`: must declare needs: [${[...needs].sort().join(", ")}] — exactly the jobs whose failure it reports`);
  }

  const permsMatch = /^\s{4}permissions:\s*$([\s\S]*?)(?=^\s{4}\S|(?![\s\S]))/m.exec(body);
  const perms = permsMatch ? permsMatch[1] : "";
  if (!/^\s{6}issues:[ \t]*write\b/m.test(perms)) {
    problems.push(`\`${job}\`: must grant \`permissions: issues: write\` — opening or commenting on the tracking issue is all it does`);
  }
  if (!/GH_TOKEN:[ \t]*\$\{\{ github\.token \}\}/.test(body)) {
    problems.push(`\`${job}\`: gh must authenticate with the job's own token (GH_TOKEN: \${{ github.token }})`);
  }

  const scripts = runBlockEntries(yaml).filter((e) => e.job === job);
  if (scripts.length !== 1) {
    problems.push(`\`${job}\`: must have exactly one \`run: |\` block (found ${scripts.length})`);
    return problems;
  }
  const script = scripts[0].script;
  if (!script.includes("gh issue list --state open --search \"\\\"$title\\\" in:title\" --json number,title")) {
    problems.push(`\`${job}\`: the tracking-issue lookup must be \`gh issue list --state open --search "\\"$title\\" in:title" --json number,title\` — a quoting slip in it finds no issue`);
  }
  if (!/--jq "\[\.\[\] \| select\(\.title == \\"\$title\\"\)\]\[0\]\.number \/\/ empty"/.test(script)) {
    problems.push(`\`${job}\`: the lookup's --jq filter must be \`"[.[] | select(.title == \\"$title\\")][0].number // empty"\` — an exact-title match whose absence yields empty, or the wrong issue is picked`);
  }
  if (!/gh issue comment "\$number"/.test(script)) {
    problems.push(`\`${job}\`: must comment on the already-open tracking issue (gh issue comment "$number") when one exists`);
  }
  if (!/gh issue create --title "\$title"/.test(script)) {
    problems.push(`\`${job}\`: must create the tracking issue (gh issue create --title "$title") when none exists`);
  }
  return problems;
}

// The alert-recovery contract (#485). An alert job's tracking issue is the
// outage signal, and without a recovery counterpart it never clears: an open
// issue could mean an outage in progress or one that ended days ago. A
// recovery job must fire exactly when the watched jobs succeeded inside a
// scheduled run (never on a green manual dispatch, which must not close what a
// scheduled failure opened, and never on a pull request), need exactly the
// jobs the matching alert job reports on, hold `issues: write` and
// authenticate gh with the job's own token, find the open tracking issue
// through the same quoted `--search` and exact-title `--jq` match, and close
// it with a comment carrying the recovering run URL — guarded so a green run
// with no open issue is a no-op. The PR-driven shape (#519) replaces the
// event-name guard with `merged` and `notFork`: the watched job is skipped
// when a PR closes without merging, and a skipped run is not a recovery, while
// a fork's pull_request token is read-only and could not close the issue.
export function recoveryJobProblems(yaml, { job, needs, cron, event = "schedule", merged = false, notFork = false }) {
  const problems = [];
  const kind = event === "schedule" ? "scheduled" : event;
  const found = workflowJobs(yaml).find((j) => j.name === job);
  if (!found) return [`links.yml has no \`${job}\` job`];
  const body = found.body;

  const condMatch = /^\s{4}if:[ \t]*(.+)$/m.exec(body);
  const cond = condMatch ? condMatch[1].trim() : "";
  if (!cond.includes("success()")) {
    problems.push(`\`${job}\`: its \`if:\` must include success() — the job exists to report a recovered run`);
  }
  if (event && !cond.includes(`github.event_name == '${event}'`)) {
    problems.push(`\`${job}\`: its \`if:\` must include github.event_name == '${event}' — only a ${kind} run may close the tracking issue a ${kind} failure opened`);
  }
  if (merged && !cond.includes("github.event.pull_request.merged == true")) {
    problems.push(`\`${job}\`: its \`if:\` must include github.event.pull_request.merged == true — the watched job is skipped when a PR closes without merging, and a skipped run is not a recovery; only a green run of the automation itself may close the tracking issue`);
  }
  if (notFork && !cond.includes("github.event.pull_request.head.repo.fork == false")) {
    problems.push(`\`${job}\`: its \`if:\` must include github.event.pull_request.head.repo.fork == false — a fork's pull_request run holds a read-only token, so the job could not close the tracking issue there and would only turn an otherwise green run red`);
  }
  if (cron) {
    if (!cond.includes(`github.event.schedule == '${cron}'`)) {
      problems.push(`\`${job}\`: its \`if:\` must include github.event.schedule == '${cron}' — only that scheduled run reports through the alert this job recovers from`);
    }
  }

  const needsMatch = /^\s{4}needs:[ \t]*\[([^\]]*)\]/m.exec(body);
  const declared = needsMatch ? needsMatch[1].split(",").map((s) => s.trim()).filter(Boolean).sort() : [];
  if (JSON.stringify(declared) !== JSON.stringify([...needs].sort())) {
    problems.push(`\`${job}\`: must declare needs: [${[...needs].sort().join(", ")}] — exactly the jobs whose failure the matching alert reports`);
  }

  const permsMatch = /^\s{4}permissions:\s*$([\s\S]*?)(?=^\s{4}\S|(?![\s\S]))/m.exec(body);
  const perms = permsMatch ? permsMatch[1] : "";
  if (!/^\s{6}issues:[ \t]*write\b/m.test(perms)) {
    problems.push(`\`${job}\`: must grant \`permissions: issues: write\` — closing the tracking issue is all it does`);
  }
  if (!/GH_TOKEN:[ \t]*\$\{\{ github\.token \}\}/.test(body)) {
    problems.push(`\`${job}\`: gh must authenticate with the job's own token (GH_TOKEN: \${{ github.token }})`);
  }

  const scripts = runBlockEntries(yaml).filter((e) => e.job === job);
  if (scripts.length !== 1) {
    problems.push(`\`${job}\`: must have exactly one \`run: |\` block (found ${scripts.length})`);
    return problems;
  }
  const script = scripts[0].script;
  if (!script.includes("gh issue list --state open --search \"\\\"$title\\\" in:title\" --json number,title")) {
    problems.push(`\`${job}\`: the tracking-issue lookup must be \`gh issue list --state open --search "\\"$title\\" in:title" --json number,title\` — a quoting slip in it finds no issue`);
  }
  if (!/--jq "\[\.\[\] \| select\(\.title == \\"\$title\\"\)\]\[0\]\.number \/\/ empty"/.test(script)) {
    problems.push(`\`${job}\`: the lookup's --jq filter must be \`"[.[] | select(.title == \\"$title\\")][0].number // empty"\` — an exact-title match whose absence yields empty, or the wrong issue is picked`);
  }
  if (!script.includes("if [ -n \"$number\" ]; then")) {
    problems.push(`\`${job}\`: the close must be guarded by \`if [ -n \"$number\" ]; then\` — a green run with no open tracking issue must be a no-op`);
  }
  if (!script.includes("gh issue close \"$number\" --comment")) {
    problems.push(`\`${job}\`: must close the tracking issue (gh issue close "$number" --comment) when one exists`);
  }
  if (!/gh issue close "\$number" --comment[^\n]*\$RUN_URL/.test(script)) {
    problems.push(`\`${job}\`: the closing comment must carry the recovering run URL ($RUN_URL) — it is the record of which run ended the outage`);
  }
  return problems;
}

// The FOSSA policy-test fallback contract (#457). On a PR whose base revision
// has no FOSSA scan, `fossa test --diff` fails with "Revision for locator ...
// was not found"; the fallback then re-runs `fossa test` on the PR revision
// just uploaded. The whole block runs only inside an already-failing step on a
// PR with the secret set, so nothing green ever executes it. The contract
// keeps the fallback reachable and the job strict.
export function fossaFallbackProblems(yaml) {
  let script = null;
  for (const entry of runBlockEntries(yaml)) {
    if (/fossa test[^\n]*--diff/.test(entry.script)) script = entry.script;
  }
  if (!script) return ["fossa.yml has no run block running `fossa test --diff` (the policy-test fallback lives there)"];
  const problems = [];
  if (!/^\s*set \+e\b/m.test(script)) {
    problems.push("the policy test must `set +e` first: GitHub runs bash with -e, so the failing `fossa test --diff` would end the step before the fallback can inspect its output");
  }
  if (!/fossa test[^\n]*--diff[^\n]*"\$FOSSA_BASE_SHA"[^\n]*2>&1/.test(script)) {
    problems.push('the diff test must run `fossa test --diff "$FOSSA_BASE_SHA"` with stderr captured (2>&1): the fallback greps the captured output for fossa\'s error');
  }
  if (!/grep -q 'was not found'/.test(script)) {
    problems.push("the fallback must trigger on fossa's exact `was not found` error (grep -q 'was not found') — a broader match would mask real failures");
  }
  const reruns = script.split("\n").filter((l) => /^\s*fossa test\b/.test(l)).filter((l) => !l.includes("--diff"));
  if (!reruns.length) {
    problems.push("the fallback must re-run `fossa test` (no --diff) on the PR revision just uploaded");
  }
  if (!/exit "\$rc"/.test(script)) {
    problems.push('the step must end `exit "$rc"` so any other failure — including a failing fallback re-run — still fails the job');
  }
  return problems;
}

// --- fixtures ---------------------------------------------------------------

const ALERT_YAML = `name: Link check

on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: "17 9 * * 1"

permissions:
  contents: read

jobs:
  availability:
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    steps:
      - run: curl https://hivecommons.dev/

  availability-alert:
    if: failure() && github.event_name == 'schedule'
    needs: [availability]
    runs-on: ubuntu-latest
    permissions:
      issues: write
    steps:
      - name: Open or update the availability issue
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          title="availability: live-site probe failing"
          number=$(gh issue list --state open --search "\\"$title\\" in:title" --json number,title \\
            --jq "[.[] | select(.title == \\"$title\\")][0].number // empty")
          if [ -n "$number" ]; then
            gh issue comment "$number" --body "Still failing: $RUN_URL"
          else
            gh issue create --title "$title" --body "failed: $RUN_URL"
          fi

  links:
    runs-on: ubuntu-latest
    steps:
      - run: scripts/check-links.sh

  test:
    runs-on: ubuntu-latest
    steps:
      - run: node --test scripts/*.test.mjs

  viewport:
    runs-on: ubuntu-latest
    steps:
      - run: node scripts/viewport-layout.mjs

  redirects:
    runs-on: ubuntu-latest
    steps:
      - run: scripts/check-redirects.sh

  weekly-alert:
    if: failure() && github.event_name == 'schedule' && github.event.schedule == '17 9 * * 1'
    needs: [links, test, viewport, redirects]
    runs-on: ubuntu-latest
    permissions:
      issues: write
    steps:
      - name: Open or update the weekly link-check issue
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          title="link check: weekly scheduled run failing"
          number=$(gh issue list --state open --search "\\"$title\\" in:title" --json number,title \\
            --jq "[.[] | select(.title == \\"$title\\")][0].number // empty")
          if [ -n "$number" ]; then
            gh issue comment "$number" --body "Still failing: $RUN_URL"
          else
            gh issue create --title "$title" --body "failed: $RUN_URL"
          fi
`;

const FOSSA_YAML = `name: FOSSA license scan

on:
  push:
    branches:
      - main
  pull_request:
    branches:
      - main

permissions:
  contents: read

jobs:
  fossa:
    name: FOSSA license scan
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - name: Run FOSSA policy test
        if: env.FOSSA_API_KEY != '' && github.event_name == 'pull_request'
        env:
          FOSSA_BASE_SHA: \${{ github.event.pull_request.base.sha }}
        run: |
          set +e
          out="$(fossa test --project hivecommons/hivecommons.github.io --diff "$FOSSA_BASE_SHA" 2>&1)"
          rc=$?
          printf '%s\\n' "$out"
          if [ "$rc" -ne 0 ] && printf '%s' "$out" | grep -q 'was not found'; then
            fossa test --project hivecommons/hivecommons.github.io
            rc=$?
          fi
          exit "$rc"
`;

const LOOKUP = 'gh issue list --state open --search "\\"$title\\" in:title" --json number,title';
const JQ = '--jq "[.[] | select(.title == \\"$title\\")][0].number // empty"';

const RECOVERY_YAML = `name: Link check

on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: "17 9 * * 1"

permissions:
  contents: read

jobs:
  availability:
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    steps:
      - run: curl https://hivecommons.dev/

  availability-recovered:
    if: success() && github.event_name == 'schedule'
    needs: [availability]
    runs-on: ubuntu-latest
    permissions:
      issues: write
    steps:
      - name: Close the availability issue on recovery
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          title="availability: live-site probe failing"
          number=$(gh issue list --state open --search "\\"$title\\" in:title" --json number,title \\
            --jq "[.[] | select(.title == \\"$title\\")][0].number // empty")
          if [ -n "$number" ]; then
            gh issue close "$number" --comment "Recovered: the scheduled availability probe passed at $(date -u +%Y-%m-%dT%H:%M:%SZ) — $RUN_URL"
          fi

  weekly-recovered:
    if: success() && github.event_name == 'schedule' && github.event.schedule == '17 9 * * 1'
    needs: [links, test, viewport, redirects]
    runs-on: ubuntu-latest
    permissions:
      issues: write
    steps:
      - name: Close the weekly link-check issue on recovery
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          title="link check: weekly scheduled run failing"
          number=$(gh issue list --state open --search "\\"$title\\" in:title" --json number,title \\
            --jq "[.[] | select(.title == \\"$title\\")][0].number // empty")
          if [ -n "$number" ]; then
            gh issue close "$number" --comment "Recovered: the weekly scheduled link check passed at $(date -u +%Y-%m-%dT%H:%M:%SZ) — $RUN_URL"
          fi
`;

// The PR-driven alert shape (#519): a single-trigger workflow whose watched
// job is a reusable-workflow call, so the alert fires on failure alone (no
// event guard to hold) but only where the run's token can write, and the
// recovery only counts a green run of the automation itself, not a skipped one.
const CLOSE_YAML = `name: Close linked issues

on:
  pull_request:
    types: [closed]

permissions:
  contents: read
  issues: write
  pull-requests: read

jobs:
  close-linked-issue:
    uses: hivecommons/infra/.github/workflows/reusable-close-linked-issues.yml@7eaab83306d9246052a49e1cbfc44a0e527e5980

  close-linked-issues-alert:
    if: failure() && github.event.pull_request.head.repo.fork == false
    needs: [close-linked-issue]
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      issues: write
    steps:
      - name: Open or update the close-linked-issues tracking issue
        env:
          GH_TOKEN: \${{ github.token }}
          GH_REPO: \${{ github.repository }}
          RUN_URL: \${{ github.server_url }}/\${{ github.repository }}/actions/runs/\${{ github.run_id }}
          PR_NUMBER: \${{ github.event.pull_request.number }}
        run: |
          title="close-linked-issues: automation failing"
          number=$(gh issue list --state open --search "\\"$title\\" in:title" --json number,title \\
            --jq "[.[] | select(.title == \\"$title\\")][0].number // empty")
          if [ -n "$number" ]; then
            gh issue comment "$number" --body "Still failing: $RUN_URL"
          else
            gh issue create --title "$title" \\
              --body "The close-linked-issues automation failed on merged PR #\${PR_NUMBER}: $RUN_URL"
          fi

  close-linked-issues-recovered:
    if: success() && github.event.pull_request.merged == true && github.event.pull_request.head.repo.fork == false
    needs: [close-linked-issue]
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      issues: write
    steps:
      - name: Close the close-linked-issues tracking issue on recovery
        env:
          GH_TOKEN: \${{ github.token }}
          GH_REPO: \${{ github.repository }}
          RUN_URL: \${{ github.server_url }}/\${{ github.repository }}/actions/runs/\${{ github.run_id }}
        run: |
          title="close-linked-issues: automation failing"
          number=$(gh issue list --state open --search "\\"$title\\" in:title" --json number,title \\
            --jq "[.[] | select(.title == \\"$title\\")][0].number // empty")
          if [ -n "$number" ]; then
            gh issue close "$number" --comment "Recovered: the close-linked-issues automation passed at $(date -u +%Y-%m-%dT%H:%M:%SZ) — $RUN_URL"
          fi
`;

test("fixture: run blocks are extracted per job, shell included, YAML indent stripped", () => {
  const entries = runBlockEntries(ALERT_YAML);
  assert.deepEqual(entries.map((e) => e.job), ["availability-alert", "weekly-alert"]);
  const alert = entries[0];
  assert.equal(alert.shell, "bash");
  assert.match(alert.script, /^title="availability: live-site probe failing"$/m);
  // The continuation line was indented one step past the block's base indent;
  // stripping the base must keep that relative indent, not flatten it.
  assert.match(alert.script, /^  --jq "/m);
  assert.ok(alert.script.split("\n").every((l) => !/^ {10}/.test(l)), "the YAML indent is stripped from every line");
  const declared = runBlockEntries("name: x\njobs:\n  a:\n    steps:\n      - shell: pwsh\n        run: |\n          if ($x) { Write-Host }\n");
  assert.deepEqual(declared, [{ job: "a", shell: "pwsh", script: "if ($x) { Write-Host }\n" }]);
});

test("fixture: a workflow without jobs, a job without steps, single-line runs and empty run blocks yield no entries", () => {
  assert.deepEqual(runBlockEntries("name: x\n"), []);
  assert.deepEqual(runBlockEntries("name: x\njobs:\n  a:\n    uses: org/r@sha\n"), []);
  assert.deepEqual(runBlockEntries("name: x\njobs:\n  a:\n    steps:\n      - run: echo hi\n"), []);
  assert.deepEqual(runBlockEntries("name: x\njobs:\n  a:\n    steps:\n      - run: |\n      - run: |\n          echo hi\n"), [
    { job: "a", shell: "bash", script: "echo hi\n" },
  ]);
});

test("fixture: bash -n accepts a sound script and reports a broken one", () => {
  assert.equal(bashParseError('if [ -n "$x" ]; then\n  echo "$x"\nfi\n'), null);
  const error = bashParseError('if [ -n "$x" ]; then\n  echo "$x"\n');
  assert.ok(error && /syntax error|unexpected end of file/.test(error), `got ${JSON.stringify(error)}`);
});

test("fixture: shellcheck findings are reported, and so is a shellcheck that cannot run", () => {
  assert.equal(shellcheckFindings("echo ok\n", () => ({ status: 0, stdout: "" })), null);
  assert.equal(shellcheckFindings("rm $x\n", () => ({ status: 1, stdout: "-:1:4: note: SC2086\n" })), "-:1:4: note: SC2086");
  assert.equal(shellcheckFindings("", () => ({ status: 3, stdout: "", stderr: "bad option\n" })), "bad option");
  assert.equal(shellcheckFindings("", () => ({ status: null, stdout: null, stderr: null, error: new Error("ENOENT") })), "Error: ENOENT");
  const workflows = [{ file: "w.yml", yaml: "name: x\njobs:\n  a:\n    steps:\n      - run: |\n          rm $x\n" }];
  assert.deepEqual(bashSyntaxProblems(workflows, () => "SC2086", "shellcheck"), ["w.yml: the `a` job's run block fails shellcheck (SC2086)"]);
  assert.deepEqual(bashSyntaxProblems([], () => null, "shellcheck"), ["no bash `run: |` block found in any workflow: the shellcheck check is vacuous"]);
});

test("fixture: every bash run block is checked, a non-bash shell is skipped, and a rejected block is reported", () => {
  const workflows = [
    { file: ".github/workflows/links.yml", yaml: ALERT_YAML },
    { file: ".github/workflows/mixed.yml", yaml: "name: x\njobs:\n  a:\n    steps:\n      - shell: pwsh\n        run: |\n          if ($x) { Write-Host }\n      - run: |\n          echo ok\n" },
  ];
  assert.deepEqual(bashSyntaxProblems(workflows, () => null), []);
  const broken = bashSyntaxProblems(workflows, (script) => (script.includes("echo ok") ? "line 1: syntax error" : null));
  assert.deepEqual(broken, [".github/workflows/mixed.yml: the `a` job's run block fails bash -n (line 1: syntax error)"]);
});

test("fixture: no bash run block anywhere is reported, not passed vacuously", () => {
  const workflows = [{ file: ".github/workflows/none.yml", yaml: "name: x\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567\n" }];
  assert.deepEqual(bashSyntaxProblems(workflows, () => null), ["no bash `run: |` block found in any workflow: the bash -n check is vacuous"]);
});

test("fixture: both alert jobs holding the contract pass", () => {
  assert.deepEqual(alertJobProblems(ALERT_YAML, { job: "availability-alert", needs: ["availability"] }), []);
  assert.deepEqual(alertJobProblems(ALERT_YAML, { job: "weekly-alert", needs: ["links", "test", "viewport", "redirects"], cron: "17 9 * * 1" }), []);
});

test("fixture: a missing alert job is reported", () => {
  const yaml = ALERT_YAML.replace("  availability-alert:", "  availability-alarm:");
  assert.deepEqual(alertJobProblems(yaml, { job: "availability-alert", needs: ["availability"] }), ["links.yml has no `availability-alert` job"]);
});

test("fixture: an if: that no longer selects failed scheduled runs is reported", () => {
  const noFailure = alertJobProblems(ALERT_YAML.replace("    if: failure() && github.event_name == 'schedule'\n", "    if: github.event_name == 'schedule'\n"), { job: "availability-alert", needs: ["availability"] });
  assert.ok(noFailure.some((p) => p.includes("must include failure()")), noFailure.join("\n"));
  const onPrs = alertJobProblems(ALERT_YAML.replace("    if: failure() && github.event_name == 'schedule'\n", "    if: failure() && github.event_name == 'push'\n"), { job: "availability-alert", needs: ["availability"] });
  assert.ok(onPrs.some((p) => p.includes("github.event_name == 'schedule'")), onPrs.join("\n"));
  const noIf = alertJobProblems(ALERT_YAML.replace("    if: failure() && github.event_name == 'schedule'\n", ""), { job: "availability-alert", needs: ["availability"] });
  assert.ok(noIf.some((p) => p.includes("must include failure()")), noIf.join("\n"));
  assert.ok(noIf.some((p) => p.includes("github.event_name == 'schedule'")), noIf.join("\n"));
});

test("fixture: weekly-alert must also gate on its own cron", () => {
  const wrongCron = alertJobProblems(ALERT_YAML.replace("github.event.schedule == '17 9 * * 1'", "github.event.schedule == '43 */6 * * *'"), { job: "weekly-alert", needs: ["links", "test", "viewport", "redirects"], cron: "17 9 * * 1" });
  assert.deepEqual(wrongCron, ["`weekly-alert`: its `if:` must include github.event.schedule == '17 9 * * 1' — only that scheduled run reports through this job"]);
});

test("fixture: a wrong, missing or reordered needs list is reported", () => {
  const wrong = alertJobProblems(ALERT_YAML.replace("    needs: [availability]", "    needs: [links]"), { job: "availability-alert", needs: ["availability"] });
  assert.deepEqual(wrong, ["`availability-alert`: must declare needs: [availability] — exactly the jobs whose failure it reports"]);
  const missing = alertJobProblems(ALERT_YAML.replace("    needs: [availability]\n", ""), { job: "availability-alert", needs: ["availability"] });
  assert.deepEqual(missing, ["`availability-alert`: must declare needs: [availability] — exactly the jobs whose failure it reports"]);
  const reordered = alertJobProblems(ALERT_YAML, { job: "weekly-alert", needs: ["redirects", "viewport", "test", "links"], cron: "17 9 * * 1" });
  assert.deepEqual(reordered, []);
});

test("fixture: missing issues: write or a foreign token is reported", () => {
  const noWrite = alertJobProblems(ALERT_YAML.replace("      issues: write", "      issues: read"), { job: "availability-alert", needs: ["availability"] });
  assert.deepEqual(noWrite, ["`availability-alert`: must grant `permissions: issues: write` — opening or commenting on the tracking issue is all it does"]);
  const noPerms = alertJobProblems(ALERT_YAML.replace("    permissions:\n      issues: write\n", ""), { job: "availability-alert", needs: ["availability"] });
  assert.deepEqual(noPerms, ["`availability-alert`: must grant `permissions: issues: write` — opening or commenting on the tracking issue is all it does"]);
  const pat = alertJobProblems(ALERT_YAML.replace("GH_TOKEN: ${{ github.token }}", "GH_TOKEN: ${{ secrets.GH_PAT }}"), { job: "availability-alert", needs: ["availability"] });
  assert.deepEqual(pat, ["`availability-alert`: gh must authenticate with the job's own token (GH_TOKEN: ${{ github.token }})"]);
});

test("fixture: a missing or duplicated run block is reported", () => {
  const inline = alertJobProblems(ALERT_YAML.replace("        run: |\n          title=\"availability: live-site probe failing\"", "        run: echo hi"), { job: "availability-alert", needs: ["availability"] });
  assert.deepEqual(inline, ["`availability-alert`: must have exactly one `run: |` block (found 0)"]);
});

test("fixture: a quoting slip in the --search argument or a typo in the --jq filter is reported", () => {
  const unquoted = alertJobProblems(ALERT_YAML.replace(LOOKUP, 'gh issue list --state open --search "$title in:title" --json number,title'), { job: "availability-alert", needs: ["availability"] });
  assert.deepEqual(unquoted, ['`availability-alert`: the tracking-issue lookup must be `gh issue list --state open --search "\\"$title\\" in:title" --json number,title` — a quoting slip in it finds no issue']);
  const loose = alertJobProblems(ALERT_YAML.replace(JQ, '--jq "[.[] | select(.title | contains($title))][0].number"'), { job: "availability-alert", needs: ["availability"] });
  assert.deepEqual(loose, ['`availability-alert`: the lookup\'s --jq filter must be `"[.[] | select(.title == \\"$title\\")][0].number // empty"` — an exact-title match whose absence yields empty, or the wrong issue is picked']);
});

test("fixture: losing either branch — comment or create — is reported", () => {
  // Both alert jobs share these lines; replaceAll mutates the pair so either
  // job can be the one under test.
  const noComment = alertJobProblems(ALERT_YAML.replaceAll('gh issue comment "$number"', "gh issue comment $number"), { job: "availability-alert", needs: ["availability"] });
  assert.deepEqual(noComment, ['`availability-alert`: must comment on the already-open tracking issue (gh issue comment "$number") when one exists']);
  const noCreate = alertJobProblems(ALERT_YAML.replaceAll('gh issue create --title "$title"', "gh issue create --title $title"), { job: "weekly-alert", needs: ["links", "test", "viewport", "redirects"], cron: "17 9 * * 1" });
  assert.deepEqual(noCreate, ['`weekly-alert`: must create the tracking issue (gh issue create --title "$title") when none exists']);
});

test("fixture: both recovery jobs holding the contract pass", () => {
  assert.deepEqual(recoveryJobProblems(RECOVERY_YAML, { job: "availability-recovered", needs: ["availability"] }), []);
  assert.deepEqual(recoveryJobProblems(RECOVERY_YAML, { job: "weekly-recovered", needs: ["links", "test", "viewport", "redirects"], cron: "17 9 * * 1" }), []);
});

test("fixture: each broken piece of the recovery contract is reported", () => {
  // Both recovery jobs share most lines; replaceAll mutates the pair so either
  // job can be the one under test, exactly as the alert fixtures do.
  const AV = { job: "availability-recovered", needs: ["availability"] };
  const WK = { job: "weekly-recovered", needs: ["links", "test", "viewport", "redirects"], cron: "17 9 * * 1" };
  const cases = [
    [
      RECOVERY_YAML.replace("  availability-recovered:", "  availability-revived:"),
      AV,
      ["links.yml has no `availability-recovered` job"],
    ],
    [
      RECOVERY_YAML.replaceAll("success() && ", ""),
      AV,
      ["`availability-recovered`: its `if:` must include success() — the job exists to report a recovered run"],
    ],
    [
      RECOVERY_YAML.replaceAll("github.event_name == 'schedule'", "github.event_name == 'push'"),
      AV,
      ["`availability-recovered`: its `if:` must include github.event_name == 'schedule' — only a scheduled run may close the tracking issue a scheduled failure opened"],
    ],
    [
      RECOVERY_YAML.replace("    if: success() && github.event_name == 'schedule'\n    needs: [availability]\n", "    needs: [availability]\n"),
      AV,
      [
        "`availability-recovered`: its `if:` must include success() — the job exists to report a recovered run",
        "`availability-recovered`: its `if:` must include github.event_name == 'schedule' — only a scheduled run may close the tracking issue a scheduled failure opened",
      ],
    ],
    [
      RECOVERY_YAML.replace("github.event.schedule == '17 9 * * 1'", "github.event.schedule == '43 */6 * * *'"),
      WK,
      ["`weekly-recovered`: its `if:` must include github.event.schedule == '17 9 * * 1' — only that scheduled run reports through the alert this job recovers from"],
    ],
    [
      RECOVERY_YAML.replace("    needs: [availability]", "    needs: [links]"),
      AV,
      ["`availability-recovered`: must declare needs: [availability] — exactly the jobs whose failure the matching alert reports"],
    ],
    [
      RECOVERY_YAML.replace("    needs: [availability]\n", ""),
      AV,
      ["`availability-recovered`: must declare needs: [availability] — exactly the jobs whose failure the matching alert reports"],
    ],
    [
      RECOVERY_YAML.replaceAll("      issues: write", "      issues: read"),
      AV,
      ["`availability-recovered`: must grant `permissions: issues: write` — closing the tracking issue is all it does"],
    ],
    [
      RECOVERY_YAML.replace("    permissions:\n      issues: write\n    steps:\n      - name: Close the availability issue on recovery\n", "    steps:\n      - name: Close the availability issue on recovery\n"),
      AV,
      ["`availability-recovered`: must grant `permissions: issues: write` — closing the tracking issue is all it does"],
    ],
    [
      RECOVERY_YAML.replaceAll("GH_TOKEN: ${{ github.token }}", "GH_TOKEN: ${{ secrets.GH_PAT }}"),
      AV,
      ["`availability-recovered`: gh must authenticate with the job's own token (GH_TOKEN: ${{ github.token }})"],
    ],
    [
      RECOVERY_YAML.replace('        run: |\n          title="availability: live-site probe failing"', "        run: echo hi"),
      AV,
      ["`availability-recovered`: must have exactly one `run: |` block (found 0)"],
    ],
    [
      RECOVERY_YAML.replaceAll(LOOKUP, 'gh issue list --state open --search "$title in:title" --json number,title'),
      AV,
      ['`availability-recovered`: the tracking-issue lookup must be `gh issue list --state open --search "\\"$title\\" in:title" --json number,title` — a quoting slip in it finds no issue'],
    ],
    [
      RECOVERY_YAML.replaceAll(JQ, '--jq "[.[] | select(.title | contains($title))][0].number"'),
      AV,
      ['`availability-recovered`: the lookup\'s --jq filter must be `"[.[] | select(.title == \\"$title\\")][0].number // empty"` — an exact-title match whose absence yields empty, or the wrong issue is picked'],
    ],
    [
      RECOVERY_YAML.replaceAll('          if [ -n "$number" ]; then\n', ""),
      AV,
      ['`availability-recovered`: the close must be guarded by `if [ -n "$number" ]; then` — a green run with no open tracking issue must be a no-op'],
    ],
    [
      RECOVERY_YAML.replace('gh issue close "$number" --comment "Recovered: the scheduled availability probe passed at $(date -u +%Y-%m-%dT%H:%M:%SZ) — $RUN_URL"', 'gh issue close "$number"'),
      AV,
      [
        '`availability-recovered`: must close the tracking issue (gh issue close "$number" --comment) when one exists',
        '`availability-recovered`: the closing comment must carry the recovering run URL ($RUN_URL) — it is the record of which run ended the outage',
      ],
    ],
    [
      RECOVERY_YAML.replaceAll(" — $RUN_URL", ""),
      AV,
      ['`availability-recovered`: the closing comment must carry the recovering run URL ($RUN_URL) — it is the record of which run ended the outage'],
    ],
  ];
  for (const [yaml, spec, expected] of cases) {
    assert.deepEqual(recoveryJobProblems(yaml, spec), expected);
  }
});

test("fixture: the close-linked-issues pair holds the PR-driven contracts", () => {
  const ALERT = { job: "close-linked-issues-alert", needs: ["close-linked-issue"], event: null, notFork: true };
  const RECOVERED = { job: "close-linked-issues-recovered", needs: ["close-linked-issue"], event: null, merged: true, notFork: true };
  assert.deepEqual(alertJobProblems(CLOSE_YAML, ALERT), []);
  assert.deepEqual(recoveryJobProblems(CLOSE_YAML, RECOVERED), []);
  // event: null is what drops the schedule guard: the same plain `if: failure()`
  // is reported when the workflow is still expected to fire on scheduled runs
  // only, so the option cannot silently disable the event check for everyone.
  const scheduled = alertJobProblems(CLOSE_YAML, { ...ALERT, event: undefined });
  assert.deepEqual(scheduled, ["`close-linked-issues-alert`: its `if:` must include github.event_name == 'schedule' — a red pull request must not file issues"]);
});

test("fixture: a missing fork guard or merged guard on the close-linked-issues pair is reported", () => {
  const noFork = CLOSE_YAML.replaceAll(" && github.event.pull_request.head.repo.fork == false", "");
  assert.deepEqual(alertJobProblems(noFork, { job: "close-linked-issues-alert", needs: ["close-linked-issue"], event: null, notFork: true }), [
    "`close-linked-issues-alert`: its `if:` must include github.event.pull_request.head.repo.fork == false — a fork's pull_request run holds a read-only token, so the alert could not open or comment on the tracking issue there and would only add a second red job to a run that is red already",
  ]);
  assert.deepEqual(recoveryJobProblems(noFork, { job: "close-linked-issues-recovered", needs: ["close-linked-issue"], event: null, merged: true, notFork: true }), [
    "`close-linked-issues-recovered`: its `if:` must include github.event.pull_request.head.repo.fork == false — a fork's pull_request run holds a read-only token, so the job could not close the tracking issue there and would only turn an otherwise green run red",
  ]);
  const noMerged = CLOSE_YAML.replace(" && github.event.pull_request.merged == true", "");
  assert.deepEqual(recoveryJobProblems(noMerged, { job: "close-linked-issues-recovered", needs: ["close-linked-issue"], event: null, merged: true, notFork: true }), [
    "`close-linked-issues-recovered`: its `if:` must include github.event.pull_request.merged == true — the watched job is skipped when a PR closes without merging, and a skipped run is not a recovery; only a green run of the automation itself may close the tracking issue",
  ]);
});

test("fixture: the fossa fallback holding its contract passes", () => {
  assert.deepEqual(fossaFallbackProblems(FOSSA_YAML), []);
  assert.deepEqual(fossaFallbackProblems(ALERT_YAML), ["fossa.yml has no run block running `fossa test --diff` (the policy-test fallback lives there)"]);
});

test("fixture: each broken piece of the fossa fallback is reported", () => {
  const cases = [
    [
      FOSSA_YAML.replace("          set +e\n", ""),
      "the policy test must `set +e` first: GitHub runs bash with -e, so the failing `fossa test --diff` would end the step before the fallback can inspect its output",
    ],
    [
      FOSSA_YAML.replace('--diff "$FOSSA_BASE_SHA" 2>&1', '--diff "$FOSSA_BASE_SHA"'),
      'the diff test must run `fossa test --diff "$FOSSA_BASE_SHA"` with stderr captured (2>&1): the fallback greps the captured output for fossa\'s error',
    ],
    [
      FOSSA_YAML.replace("grep -q 'was not found'", "grep -q 'not found'"),
      "the fallback must trigger on fossa's exact `was not found` error (grep -q 'was not found') — a broader match would mask real failures",
    ],
    [
      FOSSA_YAML.replace("            fossa test --project hivecommons/hivecommons.github.io", "            fossa test --project hivecommons/hivecommons.github.io --diff \"$FOSSA_BASE_SHA\""),
      "the fallback must re-run `fossa test` (no --diff) on the PR revision just uploaded",
    ],
    [
      FOSSA_YAML.replace('exit "$rc"', "exit 0"),
      'the step must end `exit "$rc"` so any other failure — including a failing fallback re-run — still fails the job',
    ],
  ];
  for (const [yaml, problem] of cases) {
    assert.deepEqual(fossaFallbackProblems(yaml), [problem]);
  }
});

// The refresh pull request contract (#504). The News refresh job proposes its
// regenerated page through one pull request from a fixed branch. It must look
// for that pull request among OPEN ones only: `gh pr view <branch>` also
// resolves a merged or closed pull request, so after the first refresh merges
// the job would comment on that old pull request and never open a new one,
// and the list would age past its staleness bound. The lookup must also skip
// cross-repository pull requests: `--head` matches fork branches of the same
// name, so without the filter the job would comment on an outsider's pull
// request and never open its own (#572). Both pull request texts
// must also tell the merger to close and reopen the pull request: GitHub
// starts no checks for a pull request opened or updated with the workflow's
// own token, and `main` requires them.
export const REFRESH_PR_LOOKUP = "gh pr list --head \"$branch\" --base main --state open --json number,isCrossRepository --jq 'map(select(.isCrossRepository | not))[0].number // empty'";
export const REFRESH_PR_REMINDER = "close and reopen this pull request";
export function refreshPrProblems(yaml, { job }) {
  const problems = [];
  const scripts = runBlockEntries(yaml).filter((e) => e.job === job);
  if (scripts.length !== 1) {
    return [`\`${job}\`: must have exactly one \`run: |\` block (found ${scripts.length})`];
  }
  const script = scripts[0].script;
  if (script.includes("gh pr view")) {
    problems.push(`\`${job}\`: must not use gh pr view to find the refresh pull request: it also resolves a merged or closed one, so no new pull request is ever opened after the first merge`);
  }
  if (!script.includes(REFRESH_PR_LOOKUP)) {
    problems.push(`\`${job}\`: the refresh pull request lookup must be \`${REFRESH_PR_LOOKUP}\`: only an open pull request may be updated`);
  }
  if (!script.includes("gh pr comment \"$number\"")) {
    problems.push(`\`${job}\`: must comment on the open refresh pull request by number (gh pr comment "$number")`);
  }
  if (!script.includes("gh pr create --head \"$branch\" --base main")) {
    problems.push(`\`${job}\`: must open the refresh pull request (gh pr create --head "$branch" --base main) when none is open`);
  }
  const reminders = script.split(REFRESH_PR_REMINDER).length - 1;
  if (reminders !== 2) {
    problems.push(`\`${job}\`: the comment and the new pull request body must each say "${REFRESH_PR_REMINDER}" (found ${reminders} of 2): GitHub starts no checks for a pull request opened or updated with the workflow's own token`);
  }
  return problems;
}

const NEWS_YAML = `name: News refresh

on:
  workflow_dispatch:

jobs:
  refresh:
    runs-on: ubuntu-latest
    steps:
      - name: Open or update the refresh pull request
        run: |
          branch="news/refresh"
          number="$(gh pr list --head "$branch" --base main --state open --json number,isCrossRepository --jq 'map(select(.isCrossRepository | not))[0].number // empty')"
          if [ -n "$number" ]; then
            gh pr comment "$number" --body "Refreshed. To run the checks, close and reopen this pull request."
          else
            gh pr create --head "$branch" --base main --title "t" --body "New. To run the checks, close and reopen this pull request."
          fi
`;

test("fixture: the refresh job holding the refresh pull request contract passes", () => {
  assert.deepEqual(refreshPrProblems(NEWS_YAML, { job: "refresh" }), []);
});

test("fixture: each broken piece of the refresh pull request contract is reported", () => {
  const REFRESH = { job: "refresh" };
  assert.deepEqual(refreshPrProblems(NEWS_YAML, { job: "missing" }), ["`missing`: must have exactly one `run: |` block (found 0)"]);
  const viewed = NEWS_YAML.replace(REFRESH_PR_LOOKUP, "gh pr view \"$branch\" --json number --jq .number");
  assert.deepEqual(refreshPrProblems(viewed, REFRESH), [
    "`refresh`: must not use gh pr view to find the refresh pull request: it also resolves a merged or closed one, so no new pull request is ever opened after the first merge",
    "`refresh`: the refresh pull request lookup must be `gh pr list --head \"$branch\" --base main --state open --json number,isCrossRepository --jq 'map(select(.isCrossRepository | not))[0].number // empty'`: only an open pull request may be updated",
  ]);
  const byBranch = NEWS_YAML.replace("gh pr comment \"$number\"", "gh pr comment \"$branch\"");
  assert.deepEqual(refreshPrProblems(byBranch, REFRESH), ["`refresh`: must comment on the open refresh pull request by number (gh pr comment \"$number\")"]);
  const noCreate = NEWS_YAML.replace("gh pr create --head \"$branch\" --base main", "gh pr create --base main");
  assert.deepEqual(refreshPrProblems(noCreate, REFRESH), ["`refresh`: must open the refresh pull request (gh pr create --head \"$branch\" --base main) when none is open"]);
  const oneReminder = NEWS_YAML.replace("New. To run the checks, close and reopen this pull request.", "New.");
  assert.deepEqual(refreshPrProblems(oneReminder, REFRESH), ["`refresh`: the comment and the new pull request body must each say \"close and reopen this pull request\" (found 1 of 2): GitHub starts no checks for a pull request opened or updated with the workflow's own token"]);
});

// --- the real workflows ------------------------------------------------------

const workflows = readdirSync(WORKFLOWS_DIR).filter((n) => /\.ya?ml$/.test(n)).sort()
  .map((n) => ({ file: `.github/workflows/${n}`, yaml: readFileSync(join(WORKFLOWS_DIR, n), "utf8") }));
const newsYaml = readFileSync(join(WORKFLOWS_DIR, "news.yml"), "utf8");
const linksYaml = readFileSync(join(WORKFLOWS_DIR, "links.yml"), "utf8");
const scorecardYaml = readFileSync(join(WORKFLOWS_DIR, "scorecard.yml"), "utf8");
const fossaYaml = readFileSync(join(WORKFLOWS_DIR, "fossa.yml"), "utf8");
const closeLinkedYaml = readFileSync(join(WORKFLOWS_DIR, "close-linked-issues.yml"), "utf8");
const ciRerunYaml = readFileSync(join(WORKFLOWS_DIR, "ci-rerun-request.yml"), "utf8");

test("every run: | block in every workflow parses as bash", () => {
  assert.deepEqual(bashSyntaxProblems(workflows), [], "a run block bash rejects executes only when something is already broken, so nothing else would ever catch it (#457)");
});

// A contributor without shellcheck can still run the suite; CI may never skip.
const skipLint = !process.env.CI && spawnSync("shellcheck", ["--version"]).status !== 0 ? "shellcheck is not installed" : false;
test("every run: | block in every workflow passes shellcheck", { skip: skipLint }, () => {
  assert.deepEqual(bashSyntaxProblems(workflows, shellcheckFindings, "shellcheck"), [], "fix the block, or add an inline `# shellcheck disable=SCnnnn` with its reason (#468)");
});

test("news.yml refresh job holds the refresh pull request contract", () => {
  assert.deepEqual(refreshPrProblems(newsYaml, { job: "refresh" }), []);
});

test("links.yml availability-alert holds the outage-alert contract", () => {
  assert.deepEqual(alertJobProblems(linksYaml, { job: "availability-alert", needs: ["availability"] }), []);
});

test("links.yml weekly-alert holds the outage-alert contract", () => {
  assert.deepEqual(alertJobProblems(linksYaml, { job: "weekly-alert", needs: ["build", "gem-drift", "links", "test", "viewport", "redirects"], cron: "17 9 * * 1" }), []);
  assert.match(linksYaml, /The weekly scheduled link check failed: [^\n]* Follow runbooks\/weekly-link-check-failure\.md\."/, "`weekly-alert`: the issue body must point at runbooks/weekly-link-check-failure.md (#591)");
});

test("links.yml monthly-and-drift-alert holds the outage-alert contract", () => {
  assert.deepEqual(alertJobProblems(linksYaml, { job: "monthly-and-drift-alert", needs: ["listing-drift", "story-solicitation"] }), []);
  assert.match(linksYaml, /A scheduled board job failed: [^\n]* follow runbooks\/project-listing-drift\.md, section 'The job is red'; [^\n]* follow runbooks\/story-solicitation\.md, section 'The job is red'\./, "`monthly-and-drift-alert`: the issue body must point at both runbooks' sections (#660)");
});

test("links.yml availability-recovered holds the alert-recovery contract", () => {
  assert.deepEqual(recoveryJobProblems(linksYaml, { job: "availability-recovered", needs: ["availability"] }), []);
});

test("links.yml weekly-recovered holds the alert-recovery contract", () => {
  assert.deepEqual(recoveryJobProblems(linksYaml, { job: "weekly-recovered", needs: ["build", "gem-drift", "links", "test", "viewport", "redirects"], cron: "17 9 * * 1" }), []);
});

// The push-to-main pairs (#628). `needs` is derived, not listed: every job in the
// workflow that runs on a push, so a gate added later cannot fail on main unwatched.
const CANONICAL_ONLY = "github.repository == 'hivecommons/hivecommons.github.io'";
const PUSH_PAIRS = [
  { file: "links.yml", yaml: linksYaml, alert: "main-alert", recovered: "main-recovered", title: "ci: push run on main failing" },
  { file: "fossa.yml", yaml: fossaYaml, alert: "fossa-alert", recovered: "fossa-recovered", title: "fossa: license scan on main failing" },
];
const conditionOf = (body) => /^\s{4}if:[ \t]*(.+)$/m.exec(body)?.[1].trim();
function pushGates(yaml) {
  return workflowJobs(yaml).filter(({ body }) => {
    const cond = conditionOf(body)?.replace(` && ${CANONICAL_ONLY}`, "");
    if (!cond) return true;
    if (/\b(?:success|failure|always)\(\)/.test(cond)) return false; // the alert and recovery jobs
    const runs = evalCondition(cond, { eventName: "push" });
    assert.notEqual(runs, undefined, `cannot evaluate \`if: ${cond}\``);
    return runs;
  }).map((j) => j.name);
}

for (const { file, yaml, alert, recovered, title } of PUSH_PAIRS) {
  test(`${file} ${alert} and ${recovered} hold the alert contracts for every job a push runs`, () => {
    const needs = pushGates(yaml);
    assert.ok(needs.length, `${file} has no job that runs on a push`);
    assert.deepEqual(alertJobProblems(yaml, { job: alert, needs, event: "push" }), []);
    assert.deepEqual(recoveryJobProblems(yaml, { job: recovered, needs, event: "push" }), []);
    for (const job of [alert, recovered]) {
      const { body } = workflowJobs(yaml).find((j) => j.name === job);
      assert.ok(conditionOf(body).includes(CANONICAL_ONLY), `${job}: a fork's push must not touch issues`);
      assert.ok(body.includes(`title="${title}"\n`), `${job}: the pair must share the title "${title}"`);
    }
  });
}

test("scorecard.yml analysis-alert holds the outage-alert contract", () => {
  assert.deepEqual(alertJobProblems(scorecardYaml, { job: "analysis-alert", needs: ["analysis"] }), []);
});

test("scorecard.yml analysis-recovered holds the alert-recovery contract", () => {
  assert.deepEqual(recoveryJobProblems(scorecardYaml, { job: "analysis-recovered", needs: ["analysis"] }), []);
});

test("news.yml refresh-alert holds the outage-alert contract", () => {
  assert.deepEqual(alertJobProblems(newsYaml, { job: "refresh-alert", needs: ["refresh"] }), []);
});

test("news.yml refresh-recovered holds the alert-recovery contract", () => {
  assert.deepEqual(recoveryJobProblems(newsYaml, { job: "refresh-recovered", needs: ["refresh"] }), []);
});

test("fossa.yml policy-test fallback holds its contract", () => {
  assert.deepEqual(fossaFallbackProblems(fossaYaml), []);
});

test("close-linked-issues.yml alert holds the outage-alert contract", () => {
  assert.deepEqual(alertJobProblems(closeLinkedYaml, { job: "close-linked-issues-alert", needs: ["close-linked-issue"], event: null, notFork: true }), []);
});

test("close-linked-issues.yml recovered holds the alert-recovery contract", () => {
  assert.deepEqual(recoveryJobProblems(closeLinkedYaml, { job: "close-linked-issues-recovered", needs: ["close-linked-issue"], event: null, merged: true, notFork: true }), []);
});

// The repository_dispatch shape (#678): single-trigger like close-linked-issues,
// but a dispatch run always happens on this repository's default branch with a
// writable token, so no event or fork guard applies — the pair's own guard is
// the variable that can skip the watched job.
test("ci-rerun-request.yml rerun-alert holds the outage-alert contract", () => {
  assert.deepEqual(alertJobProblems(ciRerunYaml, { job: "rerun-alert", needs: ["rerun"], event: null }), []);
});

test("ci-rerun-request.yml rerun-recovered holds the alert-recovery contract", () => {
  assert.deepEqual(recoveryJobProblems(ciRerunYaml, { job: "rerun-recovered", needs: ["rerun"], event: null }), []);
});

test("ci-rerun-request.yml alert pair carries the turned-off guard", () => {
  // The rerun job is skipped when the repository variable HIVE_CI_RERUN_REQUEST
  // is 'off', and success() is true for a skipped needed job while always()
  // evaluates the alert: without the guard, a dispatch while the automation is
  // deliberately turned off would close the tracking issue (or, cancelled, open
  // one) — the close-linked-issues pair's merged guard, in this workflow's shape.
  for (const job of ["rerun-alert", "rerun-recovered"]) {
    const cond = /^\s{4}if:[ \t]*(.+)$/m.exec(workflowJobs(ciRerunYaml).find((j) => j.name === job).body)[1];
    assert.ok(cond.includes("vars.HIVE_CI_RERUN_REQUEST != 'off'"), `${job}: its \`if:\` must include vars.HIVE_CI_RERUN_REQUEST != 'off' — the rerun job is skipped when the automation is turned off, and a run where it was skipped is neither the automation failing nor recovering`);
  }
});

test("a scheduled, push or repository-dispatch alert job also fires when a watched job hits its timeout", () => {
  const read = (name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
  for (const [file, job] of [
    ["links.yml", "availability-alert"],
    ["links.yml", "weekly-alert"],
    ["links.yml", "monthly-and-drift-alert"],
    ["links.yml", "main-alert"],
    ["fossa.yml", "fossa-alert"],
    ["news.yml", "refresh-alert"],
    ["scorecard.yml", "analysis-alert"],
    ["ci-rerun-request.yml", "rerun-alert"],
  ]) {
    const body = workflowJobs(read(file)).find((j) => j.name === job)?.body ?? "";
    assert.ok(body.includes("if: always() && (failure() || contains(needs.*.result, 'cancelled')) &&"), `${file} ${job}`);
  }
});

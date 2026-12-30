#!/usr/bin/env node
// Static gate keeping the prose about .github/workflows/links.yml honest. README.md
// (## Checks, ## Availability monitoring) and runbooks/*.md make checkable claims
// about the workflow: its name ("Link check"), which jobs exist, which run on every
// PR/push and which only on the weekly schedule / manual dispatch, the cron day and
// time, and that CI treats broken external links as warnings on PRs and pushes only.
// The runbook is read during an incident, and nothing else compares it with the
// workflow. runbooks/release-rollback.md's `## Detect` section is additionally pinned
// to name every job that runs on push to `main` and can fail the run (#684): the
// `schedule-freshness` job reports the state of the cron-triggered workflows, not the
// pushed content, so a red push run with every content gate green must not send the
// responder hunting for breakage that does not exist. Each rule has a fixture
// self-test. Zero dependencies.
// Usage: node --test scripts/workflow-docs.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evalCondition, runsOnEveryPrPush } from "./actions-if.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const CHECK_LINKS = join(HERE, "check-links.sh");
const RUNBOOKS = join(ROOT, "runbooks");
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// --- parsing ---------------------------------------------------------------

export function workflowName(yaml) {
  return /^name:[ \t]*["']?([^"'\r\n#]+?)["']?[ \t]*$/m.exec(yaml)?.[1];
}

// The `jobs:` block split into { name, body } entries.
export function workflowJobs(yaml) {
  const jobs = /^jobs:\s*$([\s\S]*)/m.exec(yaml);
  if (!jobs) return [];
  const out = [];
  for (const m of jobs[1].matchAll(/^\s{2}([A-Za-z0-9_-]+):\s*$([\s\S]*?)(?=^\s{2}[A-Za-z0-9_-]+:\s*$|(?![\s\S]))/gm)) {
    out.push({ name: m[1], body: m[2] });
  }
  return out;
}

// The job-level `if:` expression, or undefined for an unconditional job.
export function jobCondition(body) {
  return /^\s{4}if:[ \t]*(\S.*)$/m.exec(body)?.[1].trim();
}

export function triggers(yaml) {
  const on = /^on:\s*$([\s\S]*?)(?=^\S|(?![\s\S]))/m.exec(yaml)?.[1] ?? "";
  return {
    dispatch: /^\s{2}workflow_dispatch:/m.test(on),
    schedule: /^\s{2}schedule:/m.test(on),
    cron: /^\s*-\s*cron:\s*["']([^"']+)["']/m.exec(on)?.[1],
  };
}

// "17 9 * * 1" -> { hour: "09", minute: "17", day: "Monday" }; undefined when it is not a plain weekly cron.
export function parseWeeklyCron(cron) {
  const m = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+([0-7])$/.exec((cron ?? "").trim());
  if (!m) return undefined;
  return { minute: m[1].padStart(2, "0"), hour: m[2].padStart(2, "0"), day: DAYS[Number(m[3]) % 7] };
}

// The flag `links` passes only outside schedule/dispatch: `scripts/check-links.sh ${{ (<not schedule/dispatch>) && '--flag' || '' }}`.
// The broken `&& '' || '--flag'` shape always yields the flag (`''` is falsy), so it is rejected.
export function conditionalFlag(body) {
  const run = /run:[ \t]*(scripts\/check-links\.sh\b.*)$/m.exec(body)?.[1];
  const expr = run && /\$\{\{([^}]*)\}\}/.exec(run)?.[1];
  if (!expr || !/schedule|workflow_dispatch/.test(expr)) return undefined;
  return /&&\s*'(--[\w-]+)'\s*\|\|\s*(?:''|"")\s*$/.exec(expr.trim())?.[1];
}

export function acceptedFlag(script) {
  return /\[\[\s*"\$\{1:-\}"\s*==\s*"(--[\w-]+)"\s*\]\]/.exec(script)?.[1];
}

// Doc text with whitespace collapsed, split into sentences.
export function sentences(text) {
  return text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z*`])/);
}

const LIST = "`[A-Za-z][\\w-]*`(?:(?:,\\s*(?:and\\s+)?|\\s+and\\s+)`[A-Za-z][\\w-]*`)*";
const EVERY_RE = /\bevery (?:pull request|PR|push)\b/i;
const SCHEDULED_RE = /\bonly (?:on|runs)\b|\bruns only\b|\bscheduled\b|\bweekly\b|\bmanual dispatch\b/i;
const PR_PUSH_SCOPE_RE = /\b(?:on|for|to)\s+(?:PRs?|pull requests?)\s*(?:\/|and|or)\s*(?:on\s+)?push(?:es)?\b/i;
const STRICT_EVENTS_RE = /\b(?:scheduled?|weekly|manual(?:ly)?|workflow_dispatch)\b/i;
const EXTERNAL_LINKS_RE = /\bexternal\s+links?\b/i;
const WARNING_RE = /(?<![-\w])warn(?:s|ings?)?\b/i; // Not the `--external-warn` flag.

// Jobs a doc names in "`x` job" / "jobs `a`, `b` and `c`" phrases, each with what the
// surrounding sentence says about when it runs.
export function jobClaims(text) {
  const out = [];
  const phrases = [new RegExp(`\\bjobs\\s+(${LIST})`, "g"), new RegExp(`(${LIST})\\s+jobs?\\b`, "g")];
  for (const s of sentences(text)) {
    for (const re of phrases) {
      for (const m of s.matchAll(re)) {
        const end = m.index + m[0].length;
        const everyRun = EVERY_RE.test(s.slice(Math.max(0, m.index - 160), m.index) + " " + s.slice(end, end + 120));
        const scheduledOnly = SCHEDULED_RE.test(s.slice(Math.max(0, m.index - 60), m.index) + " " + s.slice(end, end + 90));
        for (const j of m[1].matchAll(/`([^`]+)`/g)) out.push({ job: j[1], everyRun, scheduledOnly });
      }
    }
  }
  return out;
}

// --- rules -----------------------------------------------------------------

export function docProblems(yaml, { docs, checkLinks }) {
  const problems = [];
  const name = workflowName(yaml);
  const jobs = workflowJobs(yaml);
  const trig = triggers(yaml);
  if (!name) problems.push("links.yml has no `name:`");
  if (!jobs.length) return [...problems, "links.yml has no jobs"];
  const cron = parseWeeklyCron(trig.cron);
  if (!cron) problems.push(`links.yml has no plain weekly \`cron:\` ("M H * * D"); found ${JSON.stringify(trig.cron)}`);

  const flag = conditionalFlag(jobs.find((j) => j.name === "links")?.body ?? "");
  if (!flag) problems.push("the `links` job does not pass a flag to scripts/check-links.sh conditionally on schedule/workflow_dispatch");
  if (checkLinks !== undefined && flag && acceptedFlag(checkLinks) !== flag) problems.push(`the \`links\` job passes \`${flag}\` but scripts/check-links.sh accepts \`${acceptedFlag(checkLinks)}\``);

  for (const [file, raw] of Object.entries(docs)) {
    const text = raw.replace(/\s+/g, " ");
    for (const m of text.matchAll(/\*\*([^*]+?)\*\* workflow\b/g)) {
      if (name && m[1] !== name) problems.push(`${file} calls the workflow "${m[1]}" but links.yml is named "${name}"`);
    }

    const claims = jobClaims(raw.replace(/\*\*/g, ""));
    for (const { job, everyRun, scheduledOnly } of claims) {
      const found = jobs.find((j) => j.name === job);
      if (!found) {
        problems.push(`${file} names a \`${job}\` job that links.yml does not define (jobs: ${jobs.map((j) => j.name).join(", ")})`);
        continue;
      }
      const cond = jobCondition(found.body);
      if (everyRun && !runsOnEveryPrPush(cond)) problems.push(`${file} says the \`${job}\` job runs on every PR/push but it carries \`if: ${cond}\``);
      if (scheduledOnly) {
        if (!cond) problems.push(`${file} says the \`${job}\` job runs only on schedule/manual dispatch but it has no \`if:\``);
        else if (!/schedule|workflow_dispatch/.test(cond) || /!=/.test(cond)) problems.push(`${file} says the \`${job}\` job runs only on schedule/manual dispatch but its \`if: ${cond}\` does not select those events`);
        if (!trig.dispatch) problems.push(`${file} describes manual dispatch for the \`${job}\` job but links.yml does not declare \`workflow_dispatch\``);
        if (!trig.schedule) problems.push(`${file} describes a schedule for the \`${job}\` job but links.yml declares no \`schedule\` trigger`);
      }
    }

    if (cron) {
      for (const m of text.matchAll(/\b([01]\d|2[0-3]):([0-5]\d)\s+UTC\b/g)) {
        if (`${m[1]}:${m[2]}` !== `${cron.hour}:${cron.minute}`) problems.push(`${file} says ${m[0]} but the cron runs at ${cron.hour}:${cron.minute} UTC`);
      }
      for (const m of text.matchAll(new RegExp(`\\b(${DAYS.join("|")})\\b`, "g"))) {
        if (m[1] !== cron.day) problems.push(`${file} says ${m[1]} but the cron runs on ${cron.day}`);
      }
    }

    for (const m of text.matchAll(/scripts\/check-links\.sh\s+\[?(--[\w-]+)/g)) {
      if (flag && m[1] !== flag) problems.push(`${file} documents \`${m[1]}\` for scripts/check-links.sh but links.yml passes \`${flag}\``);
    }
    for (const m of text.matchAll(/(--external-[\w-]+)/g)) {
      if (flag && m[1] !== flag) problems.push(`${file} mentions \`${m[1]}\` but the flag is \`${flag}\``);
    }

    // Keep the run qualifier with the warning claim. A nearby description of
    // PR/push checks or a contrasting clause about strict runs is not its scope.
    for (const sentence of sentences(raw.replace(/\*\*/g, ""))) {
      for (const clause of sentence.split(/;|,\s*but\b(?!\s+also\b)/i)) {
        if (EXTERNAL_LINKS_RE.test(clause) && WARNING_RE.test(clause) &&
            (!PR_PUSH_SCOPE_RE.test(clause) || STRICT_EVENTS_RE.test(clause))) {
          problems.push(`${file} must limit external link warnings to PR/push runs: "${clause.trim()}"`);
        }
      }
    }
  }

  // A parser that silently stops matching must not turn the gate vacuous.
  const readme = docs["README.md"];
  if (readme !== undefined) {
    if (!/\*\*[^*]+\*\* workflow\b/.test(readme.replace(/\s+/g, " "))) problems.push("README.md no longer names the workflow as a bold \"**<name>** workflow\"");
    if (!jobClaims(readme.replace(/\*\*/g, "")).length) problems.push("README.md names no job in a \"`x` job\" / \"jobs `a`, `b` and `c`\" phrase");
    if (!/\b\d\d:\d\d\s+UTC\b/.test(readme)) problems.push("README.md states no \"HH:MM UTC\" schedule time");
  }
  return problems;
}

// runbooks/release-rollback.md's `## Detect` is the responder's first read
// mid-incident (#684): a push run on `main` can be red from a job that is not a
// content gate — `schedule-freshness` reports whether the cron-triggered
// workflows are enabled, fresh and green, not the pushed commit — so every
// content gate can pass while the run stays red, and a Detect section that
// enumerates only content-gate failure modes sends the responder hunting for
// breakage that does not exist. Every job that runs on push to `main` (its
// `if:` absent, or selecting the push event for this repository) and can
// therefore fail the run must be named in that section — the same pinning
// #587 added for the runbook's `## Contain / fix forward` route. A job whose
// `if:` the parser cannot evaluate (the alert jobs gated on `always()` /
// `failure()` / `needs`) is skipped, not guessed at, the same fallback
// evalCondition's other callers use.
export function rollbackDetectProblems(yaml, runbook, repository = "hivecommons/hivecommons.github.io") {
  const problems = [];
  const jobs = workflowJobs(yaml);
  if (!jobs.length) return ["links.yml has no jobs"];
  const detect = /^## Detect\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(runbook)?.[1];
  if (detect === undefined) return ["runbooks/release-rollback.md has no `## Detect` section"];
  const flat = detect.replace(/\s+/g, " ");
  for (const job of jobs) {
    const cond = jobCondition(job.body);
    if (cond !== undefined && evalCondition(cond, { eventName: "push", repository }) !== true) continue;
    if (!flat.includes(`\`${job.name}\``)) {
      problems.push(`runbooks/release-rollback.md \`## Detect\` does not name the \`${job.name}\` job, which runs on push to \`main\` and can fail the run`);
    }
  }
  return problems;
}

// --- fixtures ---------------------------------------------------------------

const YAML = `name: Link check

on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: "17 9 * * 1"
  workflow_dispatch:

jobs:
  availability:
    if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'
    runs-on: ubuntu-latest
    steps:
      - run: curl https://a.test/

  links:
    runs-on: ubuntu-latest
    steps:
      - name: Check links
        run: scripts/check-links.sh \${{ (github.event_name != 'schedule' && github.event_name != 'workflow_dispatch') && '--external-warn' || '' }}

  test:
    runs-on: ubuntu-latest
    steps:
      - run: node --test scripts/*.test.mjs

  redirects:
    runs-on: ubuntu-latest
    steps:
      - run: scripts/check-redirects.sh

  schedule-freshness:
    if: github.event_name == 'push' && github.repository == 'hivecommons/hivecommons.github.io'
    runs-on: ubuntu-latest
    steps:
      - run: node scripts/schedule-freshness.mjs
`;

const SCRIPT = '#!/usr/bin/env bash\nif [[ "${1:-}" == "--external-warn" ]]; then\n  X=1\nfi\n';

const README = `# Site

## Checks

The **Link check** workflow (\`.github/workflows/links.yml\`) runs its \`links\`, \`test\` and
\`redirects\` jobs on every pull request and on every push to \`main\`.

- \`scripts/check-links.sh [--external-warn]\` — CI runs it with \`--external-warn\` on PRs.

## Availability monitoring

The **Link check** workflow runs every Monday at 09:17 UTC and can also be run
manually. On those runs, its separate \`availability\` job probes the live site.
External link failures are warnings on pull requests and pushes; the weekly
and manual runs fail on them.
`;

const RUNBOOK = `Intro. The **Link check** workflow runs on every PR and push to \`main\`, with jobs \`links\`, \`test\`, and \`redirects\` that validate things. The workflow's separate \`availability\` job probes the live site but runs only on the weekly schedule (Monday 09:17 UTC) and manual dispatch.

**Note: the \`availability\` job did not run on that push** (it only runs weekly on Monday or via manual dispatch).
`;

const DOCS = { "README.md": README, "runbooks/release-rollback.md": RUNBOOK };
const problems = (over = {}) => docProblems(over.yaml ?? YAML, { docs: over.docs ?? DOCS, checkLinks: over.checkLinks ?? SCRIPT });
const withDocs = (readme, runbook = RUNBOOK) => ({ docs: { "README.md": readme, "runbooks/release-rollback.md": runbook } });

test("fixture: workflow name, jobs, conditions, triggers, cron and flags are parsed", () => {
  assert.equal(workflowName(YAML), "Link check");
  const jobs = workflowJobs(YAML);
  assert.deepEqual(jobs.map((j) => j.name), ["availability", "links", "test", "redirects", "schedule-freshness"]);
  assert.equal(jobCondition(jobs[0].body), "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'");
  assert.equal(jobCondition(jobs[2].body), undefined);
  assert.equal(jobCondition(jobs[4].body), "github.event_name == 'push' && github.repository == 'hivecommons/hivecommons.github.io'");
  assert.deepEqual(triggers(YAML), { dispatch: true, schedule: true, cron: "17 9 * * 1" });
  assert.deepEqual(parseWeeklyCron("17 9 * * 1"), { minute: "17", hour: "09", day: "Monday" });
  assert.deepEqual(parseWeeklyCron("0 14 * * 0"), { minute: "00", hour: "14", day: "Sunday" });
  assert.equal(parseWeeklyCron("*/5 * * * *"), undefined);
  assert.equal(conditionalFlag(jobs[1].body), "--external-warn");
  assert.equal(conditionalFlag(jobs[2].body), undefined);
  assert.equal(acceptedFlag(SCRIPT), "--external-warn");
  assert.deepEqual(workflowJobs("name: x\n"), []);
});

test("fixture: job phrases are extracted with their run-condition context", () => {
  const claims = jobClaims(RUNBOOK.replace(/\*\*/g, ""));
  const by = (j) => claims.filter((c) => c.job === j);
  assert.ok(by("links").every((c) => c.everyRun && !c.scheduledOnly));
  assert.deepEqual(by("redirects").map((c) => c.everyRun), [true]);
  assert.ok(by("availability").length === 2 && by("availability").every((c) => c.scheduledOnly && !c.everyRun));
  const readme = jobClaims(README.replace(/\*\*/g, ""));
  assert.deepEqual(readme.map((c) => c.job), ["links", "test", "redirects", "availability"]);
  assert.deepEqual(readme.map((c) => c.everyRun), [true, true, true, false]);
});

test("fixture: consistent docs and workflow pass", () => {
  assert.deepEqual(problems(), []);
});

test("fixture: a renamed workflow is reported", () => {
  const p = problems({ yaml: YAML.replace("name: Link check", "name: Site checks") });
  assert.ok(p.includes('README.md calls the workflow "Link check" but links.yml is named "Site checks"'), p.join("\n"));
  assert.ok(p.some((x) => x.startsWith("runbooks/release-rollback.md calls the workflow")));
});

test("fixture: a job named in the docs but missing from the workflow is reported", () => {
  const p = problems({ yaml: YAML.replace("  redirects:", "  redirect-check:") });
  assert.ok(p.some((x) => x.startsWith("README.md names a `redirects` job that links.yml does not define")), p.join("\n"));
  assert.ok(p.some((x) => x.startsWith("runbooks/release-rollback.md names a `redirects` job")));
});

test("fixture: a job the docs say runs on every PR/push but is gated is reported", () => {
  const p = problems({ yaml: YAML.replace("  test:\n    runs-on", "  test:\n    if: github.event_name == 'push'\n    runs-on") });
  assert.ok(p.some((x) => x.includes("the `test` job runs on every PR/push but it carries `if: github.event_name == 'push'`")), p.join("\n"));
  const dispatchOnly = problems({ yaml: YAML.replace("  test:\n    runs-on", "  test:\n    if: github.event_name != 'pull_request'\n    runs-on") });
  assert.ok(dispatchOnly.some((x) => x.includes("the `test` job runs on every PR/push but it carries `if: github.event_name != 'pull_request'`")), dispatchOnly.join("\n"));
  // Unknown expression shapes are not guessed at: they count as a gate until the parser learns them.
  const opaque = problems({ yaml: YAML.replace("  test:\n    runs-on", "  test:\n    if: contains(github.ref, 'main')\n    runs-on") });
  assert.ok(opaque.some((x) => x.includes("the `test` job runs on every PR/push but it carries `if: contains(github.ref, 'main')`")), opaque.join("\n"));
  // A schedule trim AND-ed with a ref gate still skips PRs: the && must not be mistaken for a trim.
  const anded = problems({ yaml: YAML.replace("  test:\n    runs-on", "  test:\n    if: github.event_name != 'schedule' && github.ref == 'refs/heads/main'\n    runs-on") });
  assert.ok(anded.some((x) => x.includes("the `test` job runs on every PR/push but it carries `if:")), anded.join("\n"));
});

test("fixture: an `if:` that only trims schedule/dispatch events still runs on every PR/push", () => {
  const trim = "github.event_name != 'schedule' || github.event.schedule == '17 9 * * 1'";
  const yaml = YAML.replace("  test:\n    runs-on", `  test:\n    if: ${trim}\n    runs-on`)
    .replace("  redirects:\n    runs-on", "  redirects:\n    if: github.event_name != 'workflow_dispatch'\n    runs-on");
  assert.deepEqual(problems({ yaml }), []);
});

test("fixture: evalCondition handles the links.yml expression subset and refuses the rest", () => {
  const trim = "github.event_name != 'schedule' || github.event.schedule == '17 9 * * 1'";
  assert.equal(evalCondition(trim, { eventName: "push" }), true);
  assert.equal(evalCondition(trim, { eventName: "pull_request" }), true);
  assert.equal(evalCondition(trim, { eventName: "schedule", schedule: "43 */6 * * *" }), false);
  assert.equal(evalCondition(trim, { eventName: "schedule", schedule: "17 9 * * 1" }), true);
  assert.equal(evalCondition("(github.event_name == 'push' && github.event_name != 'x') || !(github.event_name == 'push')", { eventName: "pull_request" }), true);
  assert.equal(evalCondition("github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'", { eventName: "push" }), false);
  assert.equal(evalCondition("contains(github.ref, 'main')", { eventName: "push" }), undefined);
  assert.equal(evalCondition("github.event_name == 'push' ||", { eventName: "push" }), undefined);
  assert.equal(evalCondition("github.actor == 'x'", { eventName: "push" }), undefined);
  // `github.repository` is only known to a caller that supplies it; the repo-scoped
  // schedule-freshness condition stays unknown to callers that don't.
  assert.equal(evalCondition("github.repository == 'o/r'", { eventName: "push" }), undefined);
  assert.equal(evalCondition("github.repository == 'o/r'", { eventName: "push", repository: "o/r" }), true);
  assert.equal(evalCondition("github.repository == 'o/r'", { eventName: "push", repository: "x/y" }), false);
  assert.equal(evalCondition("github.event_name == 'push' && github.repository == 'o/r'", { eventName: "push", repository: "o/r" }), true);
  assert.equal(evalCondition("github.event_name == 'push' && github.repository == 'o/r'", { eventName: "pull_request", repository: "o/r" }), false);
  assert.equal(runsOnEveryPrPush(undefined), true);
  assert.equal(runsOnEveryPrPush(trim), true);
  assert.equal(runsOnEveryPrPush("github.event_name != 'schedule'"), true);
  assert.equal(runsOnEveryPrPush("(github.event_name != 'workflow_dispatch') || github.event_name == 'push'"), true);
  assert.equal(runsOnEveryPrPush("github.event_name == 'push'"), false);
  assert.equal(runsOnEveryPrPush("github.event_name != 'pull_request'"), false);
  assert.equal(runsOnEveryPrPush("github.event_name != 'schedule' && github.ref == 'refs/heads/main'"), false);
  assert.equal(runsOnEveryPrPush("github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'"), false);
  assert.equal(runsOnEveryPrPush("contains(github.ref, 'main')"), false);
});

test("fixture: a scheduled-only job that is unconditional or gated on other events is reported", () => {
  const open = problems({ yaml: YAML.replace(/    if: github\.event_name == 'schedule'[^\n]*\n/, "") });
  assert.ok(open.some((x) => x.includes("the `availability` job runs only on schedule/manual dispatch but it has no `if:`")), open.join("\n"));
  const wrong = problems({ yaml: YAML.replace(/    if: github\.event_name == 'schedule'[^\n]*\n/, "    if: github.event_name == 'push'\n") });
  assert.ok(wrong.some((x) => x.includes("does not select those events")), wrong.join("\n"));
  const negated = problems({ yaml: YAML.replace(/    if: github\.event_name == 'schedule'[^\n]*\n/, "    if: github.event_name != 'schedule'\n") });
  assert.ok(negated.some((x) => x.includes("does not select those events")), negated.join("\n"));
});

test("fixture: manual dispatch described but not declared, and a missing schedule, are reported", () => {
  const noDispatch = problems({ yaml: YAML.replace("  workflow_dispatch:\n", "") });
  assert.ok(noDispatch.some((x) => x.includes("does not declare `workflow_dispatch`")), noDispatch.join("\n"));
  const noSchedule = problems({ yaml: YAML.replace('  schedule:\n    - cron: "17 9 * * 1"\n', "") });
  assert.ok(noSchedule.some((x) => x.includes("declares no `schedule` trigger")), noSchedule.join("\n"));
  assert.ok(noSchedule.some((x) => x.startsWith("links.yml has no plain weekly `cron:`")));
});

test("fixture: a weekday or UTC time that disagrees with the cron is reported", () => {
  const day = problems({ yaml: YAML.replace("17 9 * * 1", "17 9 * * 2") });
  assert.ok(day.includes("README.md says Monday but the cron runs on Tuesday"), day.join("\n"));
  assert.ok(day.includes("runbooks/release-rollback.md says Monday but the cron runs on Tuesday"));
  const time = problems({ yaml: YAML.replace("17 9 * * 1", "30 6 * * 1") });
  assert.ok(time.includes("README.md says 09:17 UTC but the cron runs at 06:30 UTC"), time.join("\n"));
  assert.ok(time.includes("runbooks/release-rollback.md says 09:17 UTC but the cron runs at 06:30 UTC"));
});

test("fixture: the --external-warn flag must be passed conditionally by `links` and accepted by check-links.sh", () => {
  const renamed = problems({ yaml: YAML.replace("'--external-warn'", "'--warn-external'") });
  assert.ok(renamed.some((x) => x.includes("mentions `--external-warn` but the flag is `--warn-external`")), renamed.join("\n"));
  assert.ok(renamed.some((x) => x.includes("documents `--external-warn` for scripts/check-links.sh but links.yml passes `--warn-external`")));
  assert.ok(renamed.some((x) => x.includes("passes `--warn-external` but scripts/check-links.sh accepts `--external-warn`")));
  const unconditional = problems({ yaml: YAML.replace(/\$\{\{.*\}\}/, "--external-warn") });
  assert.ok(unconditional.some((x) => x.includes("does not pass a flag to scripts/check-links.sh conditionally")), unconditional.join("\n"));
  const broken = problems({ yaml: YAML.replace(/\$\{\{.*\}\}/, "${{ (github.event_name == 'schedule') && '' || '--external-warn' }}") });
  assert.ok(broken.some((x) => x.includes("does not pass a flag to scripts/check-links.sh conditionally")), broken.join("\n"));
  const script = problems({ checkLinks: SCRIPT.replace("--external-warn", "--warn") });
  assert.deepEqual(script, ["the `links` job passes `--external-warn` but scripts/check-links.sh accepts `--warn`"]);
});

test("fixture: external link warning claims must be scoped to PR/push runs", () => {
  const blanket = "External link failures remain warnings in the separate `links` job.";
  const readme = README.replace(/External link failures[^.]+\./, blanket);
  for (const [file, docs] of [
    ["README.md", withDocs(readme)],
    ["runbooks/release-rollback.md", withDocs(README, `${RUNBOOK}\n${blanket}`)],
    ["README.md", withDocs(`${README}\nExternal link failures warn on PR/push and on manual runs.`)],
    ["README.md", withDocs(`${README}\nExternal link failures warn on all runs, including PRs and pushes.`)],
    ["README.md", withDocs(`${README}\nPR/push runs check the checkout; external link failures only warn.`)],
  ]) {
    const found = problems(docs);
    assert.ok(found.some((problem) => problem.startsWith(`${file} must limit external link warnings to PR/push runs:`)), found.join("\n"));
  }
});

test("fixture: a README the parser can no longer read is reported instead of passing vacuously", () => {
  const p = problems(withDocs("# Site\n\n## Checks\n\nNothing here.\n"));
  assert.ok(p.some((x) => x.includes("no longer names the workflow")), p.join("\n"));
  assert.ok(p.some((x) => x.includes("names no job")));
  assert.ok(p.some((x) => x.includes("no \"HH:MM UTC\"")));
});

test("fixture: a workflow with no `on:`, no `name:`, no jobs or no `links` job is reported instead of passing vacuously", () => {
  assert.deepEqual(triggers("name: x\njobs:\n  a:\n    runs-on: ubuntu-latest\n"), { dispatch: false, schedule: false, cron: undefined });

  const unnamed = problems({ yaml: YAML.replace("name: Link check\n", "") });
  assert.ok(unnamed.includes("links.yml has no `name:`"), unnamed.join("\n"));
  // Without a name there is nothing to compare the docs' "**Link check** workflow" against.
  assert.ok(!unnamed.some((x) => x.includes("calls the workflow")), unnamed.join("\n"));

  // No jobs: the gate stops there, carrying only the name problem found so far.
  const jobless = YAML.slice(0, YAML.indexOf("jobs:"));
  assert.deepEqual(problems({ yaml: jobless }), ["links.yml has no jobs"]);
  assert.deepEqual(problems({ yaml: jobless.replace("name: Link check\n", "") }), ["links.yml has no `name:`", "links.yml has no jobs"]);

  // Jobs, but none named `links`: there is no step to read a flag from, and every
  // doc claim about `links` is a claim about an undefined job.
  const noLinks = problems({ yaml: YAML.replace("  links:\n", "  link-check:\n") });
  assert.ok(noLinks.includes("the `links` job does not pass a flag to scripts/check-links.sh conditionally on schedule/workflow_dispatch"), noLinks.join("\n"));
  assert.ok(noLinks.some((x) => x.startsWith("README.md names a `links` job that links.yml does not define")), noLinks.join("\n"));
  assert.ok(!noLinks.some((x) => x.includes("scripts/check-links.sh accepts")), noLinks.join("\n"));
});

// Runbook fixture matching the YAML fixture above: its jobs that run on push to
// `main` are links, test, redirects and schedule-freshness (availability is
// schedule-only, so Detect does not have to account for it).
const DETECT_OK = `# Runbook

## Detect

If the latest run failed, read which of its jobs is red: the \`links\`, \`test\` and \`redirects\` jobs are the content gates, and a red \`schedule-freshness\` job is not content breakage — follow the availability runbook.

## Contain / fix forward

Contain prose.
`;

test("fixture: a Detect section naming every job that runs on push to main passes (hivecommons.github.io#684)", () => {
  assert.deepEqual(rollbackDetectProblems(YAML, DETECT_OK), []);
});

test("fixture: a push-run job the Detect section does not name is reported, the pre-#684 shape", () => {
  const dropped = DETECT_OK.replace(", and a red `schedule-freshness` job is not content breakage — follow the availability runbook.", ".");
  assert.deepEqual(rollbackDetectProblems(YAML, dropped), [
    "runbooks/release-rollback.md `## Detect` does not name the `schedule-freshness` job, which runs on push to `main` and can fail the run",
  ]);
  // The content gates are Detect's to account for too, not just schedule-freshness.
  const noGates = DETECT_OK.replace("the `links`, `test` and `redirects` jobs are the content gates", "read the error output");
  assert.deepEqual(rollbackDetectProblems(YAML, noGates), [
    "runbooks/release-rollback.md `## Detect` does not name the `links` job, which runs on push to `main` and can fail the run",
    "runbooks/release-rollback.md `## Detect` does not name the `test` job, which runs on push to `main` and can fail the run",
    "runbooks/release-rollback.md `## Detect` does not name the `redirects` job, which runs on push to `main` and can fail the run",
  ]);
});

test("fixture: a job trimmed off push runs leaves Detect's scope, and a schedule-only job was never in it", () => {
  // schedule-freshness made schedule-only: no longer a push-run job, so a Detect
  // section that does not name it passes.
  const notPush = YAML.replace("    if: github.event_name == 'push' && github.repository == 'hivecommons/hivecommons.github.io'\n", "    if: github.event_name == 'schedule'\n");
  const dropped = DETECT_OK.replace(", and a red `schedule-freshness` job is not content breakage — follow the availability runbook.", ".");
  assert.deepEqual(rollbackDetectProblems(notPush, dropped), []);
  // A repo-scoped condition for another repository does not select this one's pushes.
  const elsewhere = rollbackDetectProblems(YAML, dropped, "other/repo");
  assert.deepEqual(elsewhere, []);
});

test("fixture: a missing Detect section or jobless workflow is reported instead of passing vacuously", () => {
  assert.deepEqual(rollbackDetectProblems(YAML, "# Runbook\n\nNo detect section.\n"), ["runbooks/release-rollback.md has no `## Detect` section"]);
  assert.deepEqual(rollbackDetectProblems("name: x\n", DETECT_OK), ["links.yml has no jobs"]);
});

// --- live checks over the committed tree ------------------------------------

const yaml = readFileSync(WORKFLOW, "utf8");
const docs = { "README.md": readFileSync(join(ROOT, "README.md"), "utf8") };
for (const n of readdirSync(RUNBOOKS).filter((f) => f.endsWith(".md")).sort()) docs[`runbooks/${n}`] = readFileSync(join(RUNBOOKS, n), "utf8");

test("README.md and runbooks/*.md agree with links.yml (name, jobs, run conditions, schedule, external link warnings)", () => {
  assert.deepEqual(docProblems(yaml, { docs, checkLinks: readFileSync(CHECK_LINKS, "utf8") }), [], "fix the prose to match the workflow, or update both deliberately");
});

test("runbooks/release-rollback.md `## Detect` names every links.yml job that runs on push to `main` (hivecommons.github.io#684)", () => {
  assert.deepEqual(rollbackDetectProblems(yaml, docs["runbooks/release-rollback.md"]), [], "name the job in the Detect section, or gate it out of push runs deliberately");
});

test("every alert issue title in links.yml is named in a runbook", () => {
  const titles = [...yaml.matchAll(/^\s*title="([^"]+)"$/gm)].map((m) => m[1]);
  assert.ok(titles.length > 0, "no alert titles parsed from links.yml");
  const runbooks = readdirSync(RUNBOOKS)
    .filter((f) => f.endsWith(".md"))
    .map((f) => readFileSync(join(RUNBOOKS, f), "utf8"))
    .join("\n")
    .replace(/\s+/g, " ");
  assert.deepEqual([...new Set(titles)].filter((t) => !runbooks.includes(`\`${t}\``)), []);
});

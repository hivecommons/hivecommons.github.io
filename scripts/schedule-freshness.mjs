#!/usr/bin/env node
// Freshness gate for the scheduled workflows. The availability probe and the
// weekly link-rot run in links.yml, and Scorecard's weekly analysis, exist only
// as `schedule:` triggers, and their alert jobs fire from inside a run that
// executed and failed. A schedule that stops firing emits nothing: GitHub
// disables scheduled workflows in a public repository after 60 days without
// activity, and a workflow can be disabled by hand in the Actions tab. This tool
// asks the Actions API, for every committed workflow that declares a
// `schedule:`, whether it is still `active`, whether its latest scheduled run
// is younger than twice its cron cadence, and whether that run concluded in
// failure or `cancelled` — a workflow that fails every week stays active and
// fresh while its alert issue goes unread, and a run-level cancel leaves the
// interval unmeasured with no alert issue opened, so either conclusion is a
// freshness problem too — and fails naming each workflow that misses any of
// the three.
// links.yml runs it on pushes to main, the moment activity resumes after a
// quiet period. Zero dependencies; needs `gh` with a token that can read
// Actions. See runbooks/availability-failure.md for recovery.
// Usage: GH_REPO=owner/repo node scripts/schedule-freshness.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOUR_MS = 3600 * 1000;

// Every `- cron:` value under the workflow's top-level `on: schedule:` block.
export function scheduleCrons(yaml) {
  const on = /^on:[ \t]*$([\s\S]*?)(?=^\S|(?![\s\S]))/m.exec(yaml)?.[1] ?? "";
  const schedule = /^\s{2}schedule:[ \t]*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(on)?.[1] ?? "";
  return [...schedule.matchAll(/^\s*-\s*cron:\s*["']?([^"'\r\n#]+?)["']?\s*(?:#.*)?$/gm)].map((m) => m[1]);
}

// Hours between two firings of a cron, for the shapes the workflows use:
// hourly (`M * * * *`), every N hours (`M */N * * *`), daily (`M H * * *`),
// weekly (`M H * * D`) and monthly (`M H D * *`, the story-solicitation board
// refresh, whose longest 1st-to-1st gap is 31 days). Undefined for anything
// else, so the caller reports it rather than guessing a cadence.
export function cronIntervalHours(cron) {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5 || !/^\d{1,2}$/.test(f[0]) || f[3] !== "*") return undefined;
  const [, hour, dom, , dow] = f;
  if (/^\d{1,2}$/.test(dom)) {
    return dow === "*" && /^\d{1,2}$/.test(hour) ? 31 * 24 : undefined;
  }
  if (dom !== "*") return undefined;
  if (/^[0-7]$/.test(dow) && /^\d{1,2}$/.test(hour)) return 168;
  if (dow !== "*") return undefined;
  if (hour === "*") return 1;
  const every = /^\*\/(\d{1,2})$/.exec(hour);
  if (every) return Number(every[1]);
  return /^\d{1,2}$/.test(hour) ? 24 : undefined;
}

// Run conclusions that mean the scheduled run was red or went unmeasured.
// `failure` is the plain red run; `timed_out` and `startup_failure` are the
// same verdict by another name; `cancelled` means the scheduled interval went
// unmeasured (and a run-level cancel cancels the workflow's own alert job before
// it can open a tracking issue; a job that hits `timeout-minutes` also ends the
// run `cancelled` — its alert job has already reported it, though the run
// conclusion cannot tell the two apart). `action_required` waits on a human,
// and null means the run is still in progress — neither is a failure here.
const RED_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure", "cancelled"]);

// Problems for the scheduled workflows. `scheduled` is [{ path, crons }] from
// the tree; `apiWorkflows` the Actions API's `workflows` list ({ path, state });
// `latestRuns` maps a path to its newest `event=schedule` run ({ created_at,
// html_url, conclusion }) or null; `now` is a Date.
export function freshnessProblems({ scheduled, apiWorkflows, latestRuns, now }) {
  const problems = [];
  if (!scheduled.length) return ["no committed workflow declares a `schedule:` trigger, so nothing was checked"];
  for (const { path, crons } of scheduled) {
    const file = path.split("/").pop();
    const api = apiWorkflows.find((w) => w.path === path);
    if (!api) {
      problems.push(`${path} declares a schedule but the Actions API does not list it`);
      continue;
    }
    if (api.state !== "active") {
      problems.push(`${path} is ${api.state}, so its schedule does not run; re-enable it with \`gh workflow enable ${file}\``);
      continue;
    }
    const intervals = crons.map(cronIntervalHours);
    if (intervals.includes(undefined)) {
      problems.push(`${path} has a cron whose cadence this gate cannot read (${crons.join(", ")}); teach cronIntervalHours its shape`);
      continue;
    }
    const maxHours = 2 * Math.min(...intervals);
    const run = latestRuns[path];
    if (!run) {
      // Cold start: a workflow that just landed on the default branch has not
      // had a firing of its cron yet (a weekly cron merged on a Tuesday first
      // runs the following Monday). Tolerate a workflow younger than the same
      // allowance a late run gets — twice its shortest cadence — before
      // demanding a scheduled run on record. An unparseable creation date
      // gets no tolerance.
      const createdAt = Date.parse(api.created_at ?? "");
      if (!Number.isNaN(createdAt) && (now - createdAt) / HOUR_MS <= maxHours) continue;
      problems.push(`${path} has no scheduled run on record (expected one at least every ${maxHours / 2} h)`);
      continue;
    }
    const ageHours = (now - new Date(run.created_at)) / HOUR_MS;
    if (!(ageHours <= maxHours)) {
      problems.push(`${path} last ran on schedule at ${run.created_at} (${Math.floor(ageHours)} h ago, limit ${maxHours} h): ${run.html_url}`);
    }
    // A red or cancelled latest run is fresh but broken: a workflow that
    // fails every week passes the age check above forever while whatever it
    // was watching goes stale (Scorecard's code-scanning results, the
    // availability probe's outage signal), and a run cancelled at the run level
    // cancels its own alert job before any tracking issue is opened.
    // `action_required` and in-progress runs (conclusion null) are not failures.
    if (RED_CONCLUSIONS.has(run.conclusion)) {
      problems.push(`${path} last ran on schedule at ${run.created_at} and concluded in ${run.conclusion}: ${run.html_url}`);
    }
  }
  return problems;
}

// Committed workflows under <root>/.github/workflows that declare a schedule.
export function scheduledWorkflows(root) {
  const dir = join(root, ".github", "workflows");
  return readdirSync(dir).filter((n) => /\.ya?ml$/.test(n)).sort()
    .map((n) => ({ path: `.github/workflows/${n}`, crons: scheduleCrons(readFileSync(join(dir, n), "utf8")) }))
    .filter((w) => w.crons.length);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const repo = process.env.GH_REPO;
  if (!repo) {
    console.error("::error::set GH_REPO=owner/repo");
    process.exit(2);
  }
  const gh = (path) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8" }));
  const scheduled = scheduledWorkflows(root);
  const apiWorkflows = gh(`repos/${repo}/actions/workflows?per_page=100`).workflows;
  const latestRuns = {};
  for (const { path } of scheduled) {
    const file = path.split("/").pop();
    if (apiWorkflows.find((w) => w.path === path)?.state !== "active") continue;
    latestRuns[path] = gh(`repos/${repo}/actions/workflows/${file}/runs?event=schedule&per_page=1`).workflow_runs[0] ?? null;
  }
  const problems = freshnessProblems({ scheduled, apiWorkflows, latestRuns, now: new Date() });
  for (const { path } of scheduled) {
    const run = latestRuns[path];
    console.log(`${path}: ${apiWorkflows.find((w) => w.path === path)?.state ?? "not listed"}, last scheduled run ${run?.created_at ?? "none"}${run?.conclusion ? ` (${run.conclusion})` : ""}`);
  }
  for (const p of problems) console.log(`::error::${p}`);
  process.exit(problems.length ? 1 : 0);
}

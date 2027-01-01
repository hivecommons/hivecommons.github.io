#!/usr/bin/env node
// Self-test for scripts/schedule-freshness.mjs, the gate that fails when a
// scheduled workflow is disabled or its schedule has stopped firing (#433).
// Fixtures cover each rule; the committed workflows must stay readable by the
// gate (every scheduled workflow found, every cron cadence understood); and the
// CLI is run end to end against a fake `gh` on PATH. Zero dependencies.
// Usage: node --test scripts/schedule-freshness.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { cronIntervalHours, freshnessProblems, scheduleCrons, scheduledWorkflows } from "./schedule-freshness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const TOOL = join(HERE, "schedule-freshness.mjs");
const NOW = new Date("2026-12-20T12:00:00Z");
const LINKS = ".github/workflows/links.yml";
const WEEKLY = ".github/workflows/scorecard.yml";
const SCHEDULED = [
  { path: LINKS, crons: ["17 9 * * 1", "43 */6 * * *"] },
  { path: WEEKLY, crons: ["23 5 * * 1"] },
];
const ACTIVE = [{ path: LINKS, state: "active" }, { path: WEEKLY, state: "active" }];
const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString();
const FRESH = {
  [LINKS]: { created_at: hoursAgo(5), html_url: "https://example.test/runs/1", conclusion: "success" },
  [WEEKLY]: { created_at: hoursAgo(24 * 6), html_url: "https://example.test/runs/2", conclusion: "success" },
};

test("fixture: schedule crons are read from the on: block only", () => {
  const yaml = `name: x\non:\n  push:\n    branches: [main]\n  schedule:\n    - cron: "17 9 * * 1"   # weekly\n    - cron: '43 */6 * * *'\n  workflow_dispatch:\n\njobs:\n  a:\n    steps:\n      - cron: "1 1 * * *"\n`;
  assert.deepEqual(scheduleCrons(yaml), ["17 9 * * 1", "43 */6 * * *"]);
  assert.deepEqual(scheduleCrons("name: x\non:\n  push:\n"), []);
  assert.deepEqual(scheduleCrons("name: x\n"), []);
});

test("fixture: cron cadences", () => {
  assert.equal(cronIntervalHours("17 9 * * 1"), 168);
  assert.equal(cronIntervalHours("43 */6 * * *"), 6);
  assert.equal(cronIntervalHours("5 * * * *"), 1);
  assert.equal(cronIntervalHours(" 5 3 * * * "), 24);
  // Monthly (`M H D * *`): the longest 1st-to-1st gap is 31 days.
  assert.equal(cronIntervalHours("31 10 1 * *"), 31 * 24);
  // Shapes the gate does not understand are reported, not guessed.
  for (const cron of ["5 3 * 2 *", "5 3 * * 1-5", "5 1,13 * * *", "*/5 * * * *", "5 * * * 1", "5 3 * *", "5 3 1 1 *", "5 3 1 * 1", "5 3 */2 * *", "5 3 1,15 * *"]) {
    assert.equal(cronIntervalHours(cron), undefined, cron);
  }
});

test("fixture: active workflows with recent scheduled runs pass", () => {
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: ACTIVE, latestRuns: FRESH, now: NOW }), []);
});

test("fixture: a disabled workflow is reported with its recovery command", () => {
  const apiWorkflows = [{ path: LINKS, state: "disabled_inactivity" }, { path: WEEKLY, state: "disabled_manually" }];
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows, latestRuns: FRESH, now: NOW }), [
    `${LINKS} is disabled_inactivity, so its schedule does not run; re-enable it with \`gh workflow enable links.yml\``,
    `${WEEKLY} is disabled_manually, so its schedule does not run; re-enable it with \`gh workflow enable scorecard.yml\``,
  ]);
});

test("fixture: a stale or missing scheduled run is reported against twice the shortest cadence", () => {
  const latestRuns = {
    [LINKS]: { created_at: hoursAgo(13), html_url: "https://example.test/runs/3", conclusion: "success" },
    [WEEKLY]: null,
  };
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: ACTIVE, latestRuns, now: NOW }), [
    `${LINKS} last ran on schedule at ${hoursAgo(13)} (13 h ago, limit 12 h): https://example.test/runs/3`,
    `${WEEKLY} has no scheduled run on record (expected one at least every 168 h)`,
  ]);
  // Exactly at the limit still passes; an unparseable timestamp does not.
  const edge = { [LINKS]: { created_at: hoursAgo(12), html_url: "u", conclusion: "success" }, [WEEKLY]: { created_at: "not a date", html_url: "v", conclusion: "success" } };
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: ACTIVE, latestRuns: edge, now: NOW }), [
    `${WEEKLY} last ran on schedule at not a date (NaN h ago, limit 336 h): v`,
  ]);
});

test("fixture: a latest scheduled run that concluded in failure is reported, fresh or stale", () => {
  // A red run is fresh but broken: it must be reported even inside the age
  // limit, or a workflow that fails every week passes the gate forever.
  const red = {
    [LINKS]: { created_at: hoursAgo(5), html_url: "https://example.test/runs/4", conclusion: "failure" },
    [WEEKLY]: { created_at: hoursAgo(24 * 6), html_url: "https://example.test/runs/5", conclusion: "timed_out" },
  };
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: ACTIVE, latestRuns: red, now: NOW }), [
    `${LINKS} last ran on schedule at ${hoursAgo(5)} and concluded in failure: https://example.test/runs/4`,
    `${WEEKLY} last ran on schedule at ${hoursAgo(24 * 6)} and concluded in timed_out: https://example.test/runs/5`,
  ]);
  // A red run that is also stale reports both problems, each with its own remedy.
  const redAndStale = { [LINKS]: { created_at: hoursAgo(13), html_url: "https://example.test/runs/6", conclusion: "startup_failure" }, [WEEKLY]: null };
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: ACTIVE, latestRuns: redAndStale, now: NOW }), [
    `${LINKS} last ran on schedule at ${hoursAgo(13)} (13 h ago, limit 12 h): https://example.test/runs/6`,
    `${LINKS} last ran on schedule at ${hoursAgo(13)} and concluded in startup_failure: https://example.test/runs/6`,
    `${WEEKLY} has no scheduled run on record (expected one at least every 168 h)`,
  ]);
  // A cancelled scheduled run leaves the interval unmeasured and cancels its
  // own alert job before any tracking issue opens, so it is reported too.
  const cancelled = {
    [LINKS]: { created_at: hoursAgo(5), html_url: "https://example.test/runs/7", conclusion: "cancelled" },
    [WEEKLY]: FRESH[WEEKLY],
  };
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: ACTIVE, latestRuns: cancelled, now: NOW }), [
    `${LINKS} last ran on schedule at ${hoursAgo(5)} and concluded in cancelled: https://example.test/runs/7`,
  ]);
  // action_required and in-progress (null) runs are not failures.
  const notRed = {
    [LINKS]: { created_at: hoursAgo(5), html_url: "https://example.test/runs/10", conclusion: "action_required" },
    [WEEKLY]: { created_at: hoursAgo(24 * 6), html_url: "https://example.test/runs/8", conclusion: null },
  };
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: ACTIVE, latestRuns: notRed, now: NOW }), []);
  // A run object with no conclusion at all (an older fixture shape) is not a failure either.
  const legacy = { [LINKS]: { created_at: hoursAgo(5), html_url: "https://example.test/runs/9" }, [WEEKLY]: FRESH[WEEKLY] };
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: ACTIVE, latestRuns: legacy, now: NOW }), []);
});

test("fixture: a workflow too young for its cron to have fired is tolerated without a run", () => {
  // Cold start (#504's News refresh shape): a weekly cron merged on an off
  // day has no scheduled run on record until its first firing. A workflow
  // younger than the same allowance a late run gets — twice its shortest
  // cadence — is not reported.
  const latestRuns = { [LINKS]: { created_at: hoursAgo(5), html_url: "u" }, [WEEKLY]: null };
  const young = [{ path: LINKS, state: "active" }, { path: WEEKLY, state: "active", created_at: hoursAgo(24 * 5) }];
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: young, latestRuns, now: NOW }), []);
  // Past that allowance the missing run is a problem again, and an
  // unparseable creation date gets no tolerance at all.
  const aged = [{ path: LINKS, state: "active" }, { path: WEEKLY, state: "active", created_at: hoursAgo(24 * 15) }];
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: aged, latestRuns, now: NOW }), [
    `${WEEKLY} has no scheduled run on record (expected one at least every 168 h)`,
  ]);
  const undated = [{ path: LINKS, state: "active" }, { path: WEEKLY, state: "active", created_at: "not a date" }];
  assert.deepEqual(freshnessProblems({ scheduled: SCHEDULED, apiWorkflows: undated, latestRuns, now: NOW }), [
    `${WEEKLY} has no scheduled run on record (expected one at least every 168 h)`,
  ]);
});

test("fixture: unlisted workflows, unreadable crons and an empty tree are reported", () => {
  const scheduled = [{ path: LINKS, crons: ["5 3 1 1 *"] }, { path: WEEKLY, crons: ["23 5 * * 1"] }];
  assert.deepEqual(freshnessProblems({ scheduled, apiWorkflows: [ACTIVE[0]], latestRuns: {}, now: NOW }), [
    `${LINKS} has a cron whose cadence this gate cannot read (5 3 1 1 *); teach cronIntervalHours its shape`,
    `${WEEKLY} declares a schedule but the Actions API does not list it`,
  ]);
  assert.deepEqual(freshnessProblems({ scheduled: [], apiWorkflows: ACTIVE, latestRuns: {}, now: NOW }), [
    "no committed workflow declares a `schedule:` trigger, so nothing was checked",
  ]);
});

test("committed workflows: every scheduled workflow is found and its cadence understood", () => {
  const found = scheduledWorkflows(ROOT);
  const paths = found.map((w) => w.path);
  assert.ok(paths.includes(LINKS), "links.yml declares its schedules");
  assert.ok(paths.includes(WEEKLY), "scorecard.yml declares its schedule");
  for (const { path, crons } of found) {
    for (const cron of crons) assert.notEqual(cronIntervalHours(cron), undefined, `${path}: ${cron}`);
  }
  assert.equal(Math.min(...found.find((w) => w.path === LINKS).crons.map(cronIntervalHours)), 6);
});

test("CLI: queries the Actions API through gh and fails on a disabled workflow", () => {
  const bin = mkdtempSync(join(tmpdir(), "schedule-freshness-"));
  try {
    // Fake `gh api <path>`: lists every committed scheduled workflow in
    // $FAKE_STATE and answers each runs query with one run created just now.
    writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$2" in
  repos/o/r/actions/workflows\\?*)
    printf '{"workflows":['; sep=''
    for p in $FAKE_PATHS; do printf '%s{"path":"%s","state":"%s"}' "$sep" "$p" "$FAKE_STATE"; sep=','; done
    printf ']}\\n' ;;
  repos/o/r/actions/workflows/*/runs\\?event=schedule\\&per_page=1)
    printf '{"workflow_runs":[{"created_at":"%s","html_url":"https://example.test/run","conclusion":"%s"}]}\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "\${FAKE_CONCLUSION:-success}" ;;
  *) echo "unexpected gh call: $*" >&2; exit 3 ;;
esac
`);
    chmodSync(join(bin, "gh"), 0o755);
    const paths = scheduledWorkflows(ROOT).map((w) => w.path).join(" ");
    const run = (env) => spawnSync(process.execPath, [TOOL], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, FAKE_PATHS: paths, ...env },
    });

    const ok = run({ GH_REPO: "o/r", FAKE_STATE: "active" });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /\.github\/workflows\/links\.yml: active, last scheduled run \d{4}-/);
    assert.match(ok.stdout, /last scheduled run \d{4}-\d{2}-\d{2}T[0-9:]+Z \(success\)/);

    const red = run({ GH_REPO: "o/r", FAKE_STATE: "active", FAKE_CONCLUSION: "failure" });
    assert.equal(red.status, 1, red.stdout + red.stderr);
    assert.match(red.stdout, /::error::\.github\/workflows\/links\.yml last ran on schedule at .* and concluded in failure: https:\/\/example\.test\/run/);

    const cancelled = run({ GH_REPO: "o/r", FAKE_STATE: "active", FAKE_CONCLUSION: "cancelled" });
    assert.equal(cancelled.status, 1, cancelled.stdout + cancelled.stderr);
    assert.match(cancelled.stdout, /::error::\.github\/workflows\/links\.yml last ran on schedule at .* and concluded in cancelled: https:\/\/example\.test\/run/);

    const off = run({ GH_REPO: "o/r", FAKE_STATE: "disabled_inactivity" });
    assert.equal(off.status, 1, off.stdout + off.stderr);
    assert.match(off.stdout, /::error::\.github\/workflows\/links\.yml is disabled_inactivity/);
    assert.match(off.stdout, /last scheduled run none/);

    const noRepo = run({ GH_REPO: "" });
    assert.equal(noRepo.status, 2);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

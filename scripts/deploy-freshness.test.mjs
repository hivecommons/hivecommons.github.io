#!/usr/bin/env node
// Self-test for scripts/deploy-freshness.mjs, the deployment-freshness step the
// scheduled availability job runs after the live probe (#442): a 200 with the
// right bytes cannot tell a healthy deploy from a stalled one, because a failed
// Pages build keeps serving the last successful build. Fixtures cover each
// verdict (failed, unrecognised or stuck deployment, stalled behind main,
// diverged from main's history, in flight, catching up, quiet-but-current), the
// wiring of the step into links.yml, and the CLI end to end against a fake
// `gh` on PATH. Zero dependencies.
// Usage: node --test scripts/deploy-freshness.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { STALENESS_HOURS, deploymentProblems, newestDeployment, newestStatus, wiringProblems } from "./deploy-freshness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const TOOL = join(HERE, "deploy-freshness.mjs");
const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const NOW = new Date("2026-12-20T12:00:00Z");
const HEAD = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const OLD = "f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1f6e5";
const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString();
const deployment = (sha, ageHours) => ({ id: 7, sha, created_at: hoursAgo(ageHours), environment: "github-pages" });
const status = (state) => [{ id: 2, state }];

test("fixture: newestDeployment and newestStatus pick the highest id regardless of order", () => {
  assert.equal(newestDeployment([]), null);
  assert.equal(newestDeployment(undefined), null);
  assert.equal(newestDeployment([{ id: 3, sha: "c" }, { id: 9, sha: "a" }, { id: 1, sha: "b" }]).sha, "a");
  assert.equal(newestStatus([]), null);
  assert.equal(newestStatus(undefined), null);
  assert.equal(newestStatus([{ id: 3, state: "pending" }, { id: 9, state: "success" }, { id: 1, state: "failure" }]).state, "success");
  // A missing id counts as 0, so an id-less entry never wins over an id-ful one.
  assert.equal(newestStatus([{ state: "success" }, { id: 1, state: "pending" }]).state, "pending");
  assert.equal(newestStatus([{ id: 1, state: "pending" }, { state: "success" }]).state, "pending");
  assert.equal(newestDeployment([{ sha: "x" }, { id: 1, sha: "y" }]).sha, "y");
});

test("fixture: a deployment of the current HEAD is healthy however old it is (a quiet repository is not a false positive)", () => {
  assert.deepEqual(deploymentProblems({ deployment: deployment(HEAD, 24 * 30), statuses: status("success"), headSha: HEAD, now: NOW }), []);
});

test("fixture: a missing HEAD SHA, deployment or status is reported, not crashed on", () => {
  assert.deepEqual(deploymentProblems({ deployment: deployment(HEAD, 1), statuses: status("success"), headSha: "", now: NOW }),
    ["no main HEAD SHA to compare the deployment against (set HEAD_SHA)"]);
  assert.deepEqual(deploymentProblems({ deployment: null, statuses: [], headSha: HEAD, now: NOW }),
    ["the github-pages environment has no deployment on record: the Pages pipeline has never deployed, so the live site cannot be current"]);
  assert.deepEqual(deploymentProblems({ deployment: deployment(HEAD, 1), statuses: [], headSha: HEAD, now: NOW }),
    [`deployment ${HEAD} (7) has no status on record, so its outcome cannot be read`]);
});

test("fixture: a failed or errored deployment is the #428 post-merge blind spot and is reported", () => {
  for (const state of ["failure", "error"]) {
    assert.deepEqual(deploymentProblems({ deployment: deployment(HEAD, 1), statuses: status(state), headSha: HEAD, now: NOW }),
      [`the newest github-pages deployment (${HEAD}) is "${state}": a failed Pages build keeps serving the last successful build, so the live site is stale`]);
  }
});

test("fixture: an unrecognised status is reported rather than guessed", () => {
  assert.deepEqual(deploymentProblems({ deployment: deployment(HEAD, 1), statuses: status("weird"), headSha: HEAD, now: NOW }),
    [`the newest github-pages deployment (${HEAD}) has an unrecognised status "weird"; teach scripts/deploy-freshness.mjs what it means`]);
});

test("fixture: an in-flight deployment passes while recent and is reported as stuck past the window", () => {
  for (const state of ["pending", "queued", "in_progress"]) {
    assert.deepEqual(deploymentProblems({ deployment: deployment(HEAD, 1), statuses: status(state), headSha: HEAD, now: NOW }), [], state);
  }
  assert.deepEqual(deploymentProblems({ deployment: deployment(HEAD, 50), statuses: status("in_progress"), headSha: HEAD, now: NOW }),
    [`the newest github-pages deployment (${HEAD}) has been "in_progress" for 50 h (limit ${STALENESS_HOURS} h): the Pages build is stuck`]);
  // Exactly at the limit still passes; an unparseable timestamp does not.
  assert.deepEqual(deploymentProblems({ deployment: deployment(HEAD, STALENESS_HOURS), statuses: status("pending"), headSha: HEAD, now: NOW }), []);
  assert.deepEqual(deploymentProblems({ deployment: { id: 7, sha: HEAD, created_at: "not a date" }, statuses: status("pending"), headSha: HEAD, now: NOW }),
    [`the newest github-pages deployment (${HEAD}) has been "pending" for NaN h (limit ${STALENESS_HOURS} h): the Pages build is stuck`]);
});

test("fixture: a deployment behind main passes while catching up and is reported as stalled past the window", () => {
  assert.deepEqual(deploymentProblems({ deployment: deployment(OLD, 2), statuses: status("success"), headSha: HEAD, compareStatus: "ahead", now: NOW }), []);
  assert.deepEqual(deploymentProblems({ deployment: deployment(OLD, STALENESS_HOURS), statuses: status("success"), headSha: HEAD, compareStatus: "ahead", now: NOW }), [],
    "exactly at the limit still passes");
  assert.deepEqual(deploymentProblems({ deployment: deployment(OLD, 50), statuses: status("success"), headSha: HEAD, compareStatus: "ahead", now: NOW }),
    [`Pages is serving ${OLD} (50 h old, limit ${STALENESS_HOURS} h) while main is at ${HEAD}: the deployment is stalled or stopped picking up pushes`]);
  assert.deepEqual(deploymentProblems({ deployment: { id: 7, sha: OLD, created_at: "not a date" }, statuses: status("success"), headSha: HEAD, compareStatus: "ahead", now: NOW }),
    [`Pages is serving ${OLD} (NaN h old, limit ${STALENESS_HOURS} h) while main is at ${HEAD}: the deployment is stalled or stopped picking up pushes`]);
});

test("fixture: a deployment ahead of this run's HEAD passes (a push raced the probe); a diverged or uncompareable one is reported", () => {
  assert.deepEqual(deploymentProblems({ deployment: deployment(OLD, 1), statuses: status("success"), headSha: HEAD, compareStatus: "behind", now: NOW }), []);
  assert.deepEqual(deploymentProblems({ deployment: deployment(OLD, 1), statuses: status("success"), headSha: HEAD, compareStatus: "diverged", now: NOW }),
    [`Pages is serving ${OLD}, which is not in main's history (main is at ${HEAD}): the deployment did not come from main`]);
  assert.deepEqual(deploymentProblems({ deployment: deployment(OLD, 1), statuses: status("success"), headSha: HEAD, now: NOW }),
    [`the deployed commit ${OLD} differs from main HEAD ${HEAD} but no comparison was given`]);
});

const WIRED_YAML = `name: Link check

on:
  push:
    branches: [main]
  schedule:
    - cron: "43 */6 * * *"

jobs:
  availability:
    if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
      deployments: read
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check live Pages availability
        run: |
          curl https://hivecommons.dev/
      - name: Check the Pages deployment is current
        env:
          GH_TOKEN: \${{ github.token }}
          GH_REPO: \${{ github.repository }}
          HEAD_SHA: \${{ github.sha }}
        run: node scripts/deploy-freshness.mjs
`;

test("fixture: a wired availability job passes; a dropped step, permission, HEAD_SHA or GH_TOKEN is reported", () => {
  assert.deepEqual(wiringProblems(WIRED_YAML), []);
  assert.deepEqual(wiringProblems("name: x\njobs:\n  links:\n"), ["links.yml has no availability job to carry the deploy-freshness step"]);
  const noStep = wiringProblems(WIRED_YAML.replace("      - name: Check the Pages deployment is current\n        env:\n          GH_TOKEN: \${{ github.token }}\n          GH_REPO: \${{ github.repository }}\n          HEAD_SHA: \${{ github.sha }}\n        run: node scripts/deploy-freshness.mjs\n", ""));
  assert.deepEqual(noStep, [
    "the availability job does not run scripts/deploy-freshness.mjs: a stalled Pages deploy keeps every check green (#442)",
    "the deploy-freshness step does not pass HEAD_SHA: ${{ github.sha }}, the main HEAD the deployment is compared against",
    "the deploy-freshness step does not pass GH_TOKEN: ${{ github.token }}, so its gh calls cannot authenticate",
  ], noStep.join("\n"));
  const noPerm = wiringProblems(WIRED_YAML.replace("      deployments: read\n", ""));
  assert.deepEqual(noPerm, ["the availability job grants no `deployments: read` permission, so the deploy-freshness step cannot read the Pages deployment"]);
  const noSha = wiringProblems(WIRED_YAML.replace("HEAD_SHA: \${{ github.sha }}", "HEAD_SHA: hardcoded"));
  assert.deepEqual(noSha, ["the deploy-freshness step does not pass HEAD_SHA: ${{ github.sha }}, the main HEAD the deployment is compared against"]);
  const noToken = wiringProblems(WIRED_YAML.replace("GH_TOKEN: \${{ github.token }}", "GH_TOKEN: x"));
  assert.deepEqual(noToken, ["the deploy-freshness step does not pass GH_TOKEN: ${{ github.token }}, so its gh calls cannot authenticate"]);
});

test("CLI: reads the deployments API through gh and passes on a current successful deployment", () => {
  const bin = mkdtempSync(join(tmpdir(), "deploy-freshness-"));
  try {
    // Fake `gh api <path>`: one deployment (or none when FAKE_SHA is empty),
    // its statuses, and the compare verdict, all driven by FAKE_* variables.
    writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$2" in
  repos/o/r/deployments\\?environment=github-pages\\&per_page=10)
    if [ -n "$FAKE_SHA" ]; then
      printf '[{"id":7,"sha":"%s","created_at":"%s"}]\\n' "$FAKE_SHA" "$(date -u -d "@$(( $(date -u +%s) - FAKE_AGE_HOURS * 3600 ))" +%Y-%m-%dT%H:%M:%SZ)"
    else
      printf '[]\\n'
    fi ;;
  repos/o/r/deployments/7/statuses\\?per_page=100)
    printf '[{"id":2,"state":"%s"}]\\n' "$FAKE_STATE" ;;
  repos/o/r/compare/*)
    if [ -n "$FAKE_COMPARE_FAIL" ]; then echo "gh: Not Found" >&2; exit 1; fi
    printf '{"status":"%s"}\\n' "$FAKE_COMPARE" ;;
  *) echo "unexpected gh call: $*" >&2; exit 3 ;;
esac
`);
    chmodSync(join(bin, "gh"), 0o755);
    const run = (env) => spawnSync(process.execPath, [TOOL], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, GH_REPO: "o/r", HEAD_SHA: HEAD, FAKE_STATE: "success", ...env },
    });

    const ok = run({ FAKE_SHA: HEAD, FAKE_AGE_HOURS: 24 * 30 });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, new RegExp(`github-pages deployment ${HEAD} \\(success, `));

    const failed = run({ FAKE_SHA: HEAD, FAKE_AGE_HOURS: 1, FAKE_STATE: "failure" });
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.match(failed.stdout, /::error::the newest github-pages deployment .* is "failure"/);

    const stale = run({ FAKE_SHA: OLD, FAKE_AGE_HOURS: 50, FAKE_COMPARE: "ahead" });
    assert.equal(stale.status, 1, stale.stdout + stale.stderr);
    assert.match(stale.stdout, /::error::Pages is serving .* \(50 h old, limit 48 h\)/);
    assert.match(stale.stdout, /\(deployment ahead of HEAD\)/);

    const divergedBy404 = run({ FAKE_SHA: OLD, FAKE_AGE_HOURS: 1, FAKE_COMPARE_FAIL: 1 });
    assert.equal(divergedBy404.status, 1, divergedBy404.stdout + divergedBy404.stderr);
    assert.match(divergedBy404.stdout, /::error::Pages is serving .* which is not in main's history/);

    const none = run({ FAKE_SHA: "" });
    assert.equal(none.status, 1, none.stdout + none.stderr);
    assert.match(none.stdout, /::error::the github-pages environment has no deployment on record/);
    assert.match(none.stdout, /github-pages deployment none \(no status\)/);

    assert.equal(run({ HEAD_SHA: "" }).status, 2);
    assert.equal(run({ GH_REPO: "" }).status, 2);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("links.yml: the availability job runs the deploy-freshness step with the permissions and inputs it needs", () => {
  assert.deepEqual(wiringProblems(readFileSync(WORKFLOW, "utf8")), [],
    "the deploy-freshness wiring in .github/workflows/links.yml drifted; update the workflow or scripts/deploy-freshness.mjs's wiringProblems");
});

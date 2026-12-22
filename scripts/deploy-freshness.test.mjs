#!/usr/bin/env node
// Self-test for scripts/deploy-freshness.mjs, the deployment-freshness step the
// scheduled availability job runs after the live probe (#442): a 200 with the
// right bytes cannot tell a healthy deploy from a stalled one, because a failed
// Pages build keeps serving the last successful build. Fixtures cover each
// verdict (failed, unrecognised or stuck deployment, stalled behind main,
// diverged from main's history, in flight, catching up, quiet-but-current), the
// wiring of the step into links.yml, and the CLI end to end against a fake
// `gh` on PATH. The `--siblings` pass (#511) extends the same rule to the
// sibling Pages project repos behind check-links.sh's PROJECT_SITES prefixes:
// fixtures cover the parser that reads each entry's `# owner/repo` comment, the
// wiring of the pass into links.yml, the CLI end to end against a fake `gh`
// answering per-repo API calls, and the live tree's pins — every PROJECT_SITES
// entry must name its sibling repo, and the availability runbook must carry a
// triage row for a sibling deploy stalled behind its main. Zero dependencies.
// Usage: node --test scripts/deploy-freshness.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { STALENESS_HOURS, deploymentProblems, newestDeployment, newestStatus, projectSiteRepos, wiringProblems } from "./deploy-freshness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const TOOL = join(HERE, "deploy-freshness.mjs");
const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const CHECKER = join(HERE, "check-links.sh");
const RUNBOOK = join(ROOT, "runbooks", "availability-failure.md");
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

const SITES_FIXTURE = `PROJECT_SITES=(
  /software-factory/   # hivecommons/software-factory

  '/quoted-site/'      # hivecommons/quoted
  "/double-quoted/"    # hivecommons/double
  /no-comment/
  /wrong-comment/      # not-a-repo-slug
  /prose-comment/      # served by hivecommons/prose but only in prose after a word
)
`;

test("fixture: projectSiteRepos pairs each PROJECT_SITES prefix with the owner/repo its comment names", () => {
  assert.deepEqual(projectSiteRepos(SITES_FIXTURE), [
    { prefix: "/software-factory/", repo: "hivecommons/software-factory" },
    { prefix: "/quoted-site/", repo: "hivecommons/quoted" },
    { prefix: "/double-quoted/", repo: "hivecommons/double" },
    { prefix: "/no-comment/", repo: null },
    { prefix: "/wrong-comment/", repo: null },
    // The repo must be the comment's first word: a prose comment naming it
    // later is not the machine-readable form, so it reads as absent.
    { prefix: "/prose-comment/", repo: null },
  ]);
  assert.deepEqual(projectSiteRepos(SITES_FIXTURE.replace("PROJECT_SITES=(", "OTHER=(")), []);
  assert.deepEqual(projectSiteRepos("PROJECT_SITES=(\n)\n"), []);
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
      - name: Check the sibling project-site deployments are current
        env:
          GH_TOKEN: \${{ github.token }}
        run: node scripts/deploy-freshness.mjs --siblings
`;

const MAIN_STEP = `      - name: Check the Pages deployment is current
        env:
          GH_TOKEN: \${{ github.token }}
          GH_REPO: \${{ github.repository }}
          HEAD_SHA: \${{ github.sha }}
        run: node scripts/deploy-freshness.mjs
`;
const SIBLING_STEP = `      - name: Check the sibling project-site deployments are current
        env:
          GH_TOKEN: \${{ github.token }}
        run: node scripts/deploy-freshness.mjs --siblings
`;

test("fixture: a wired availability job passes; a dropped step, permission, HEAD_SHA or GH_TOKEN is reported", () => {
  assert.deepEqual(wiringProblems(WIRED_YAML), []);
  assert.deepEqual(wiringProblems("name: x\njobs:\n  links:\n"), ["links.yml has no availability job to carry the deploy-freshness step"]);
  const noStep = wiringProblems(WIRED_YAML.replace(MAIN_STEP, ""));
  assert.deepEqual(noStep, [
    "the availability job does not run scripts/deploy-freshness.mjs: a stalled Pages deploy keeps every check green (#442)",
    "the deploy-freshness step does not pass HEAD_SHA: ${{ github.sha }}, the main HEAD the deployment is compared against",
  ], noStep.join("\n"));
  // The sibling pass is a separate step (#511): dropping it reopens the blind
  // spot for the project sites even with the main step intact.
  const noSibling = wiringProblems(WIRED_YAML.replace(SIBLING_STEP, ""));
  assert.deepEqual(noSibling, ["the availability job does not run scripts/deploy-freshness.mjs --siblings: a stalled sibling project-site deploy serves stale homepage-hero content with every check green (#511)"], noSibling.join("\n"));
  const noPerm = wiringProblems(WIRED_YAML.replace("      deployments: read\n", ""));
  assert.deepEqual(noPerm, ["the availability job grants no `deployments: read` permission, so the deploy-freshness step cannot read the Pages deployment"]);
  const noSha = wiringProblems(WIRED_YAML.replace("HEAD_SHA: \${{ github.sha }}", "HEAD_SHA: hardcoded"));
  assert.deepEqual(noSha, ["the deploy-freshness step does not pass HEAD_SHA: ${{ github.sha }}, the main HEAD the deployment is compared against"]);
  const noToken = wiringProblems(WIRED_YAML.replace("GH_TOKEN: \${{ github.token }}", "GH_TOKEN: x"));
  assert.deepEqual(noToken, ["a deploy-freshness step does not pass GH_TOKEN: ${{ github.token }}, so its gh calls cannot authenticate"], noToken.join("\n"));
  const noSiblingToken = wiringProblems(WIRED_YAML.replace(SIBLING_STEP, SIBLING_STEP.replace("GH_TOKEN: \${{ github.token }}", "GH_TOKEN: x")));
  assert.deepEqual(noSiblingToken, ["a deploy-freshness step does not pass GH_TOKEN: ${{ github.token }}, so its gh calls cannot authenticate"], noSiblingToken.join("\n"));
  // An availability job that runs neither pass (so no run lines and no tokens
  // exist to count) is reported on every axis at once.
  const bare = "name: x\njobs:\n  availability:\n    steps:\n      - run: curl https://hivecommons.dev/\n  links:\n    steps:\n      - run: echo hi\n";
  assert.deepEqual(wiringProblems(bare), [
    "the availability job does not run scripts/deploy-freshness.mjs: a stalled Pages deploy keeps every check green (#442)",
    "the availability job does not run scripts/deploy-freshness.mjs --siblings: a stalled sibling project-site deploy serves stale homepage-hero content with every check green (#511)",
    "the availability job grants no `deployments: read` permission, so the deploy-freshness step cannot read the Pages deployment",
    "the deploy-freshness step does not pass HEAD_SHA: ${{ github.sha }}, the main HEAD the deployment is compared against",
  ], bare);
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

test("CLI: --siblings reads the sibling list from check-links.sh and checks each sibling's deployment against its own main", () => {
  const bin = mkdtempSync(join(tmpdir(), "deploy-freshness-siblings-"));
  const fixtures = join(bin, "fixtures");
  try {
    // Fake `gh api <path>` keyed by repository: the sibling pass asks the same
    // three endpoints of each repo PROJECT_SITES names, plus that repo's main
    // HEAD. Per-repo answers come from fixture files ($FAKE_DIR/<repo>.sha,
    // .state, .age, .gone) the test writes per scenario, so the fake answers
    // whatever repos scripts/check-links.sh declares.
    writeFileSync(join(bin, "gh"), `#!/bin/sh
repo="$(printf '%s' "$2" | sed -n 's|^repos/\\([^/]*\\)/\\([^/]*\\)/.*|\\1/\\2|p')"
key="$(printf '%s' "$repo" | tr '/-' '__')"
dir="$FAKE_DIR/$key"
case "$2" in
  repos/*/commits/main)
    if [ -f "$dir.gone" ]; then echo "gh: Not Found" >&2; exit 1; fi
    printf '{"sha":"%s"}\\n' "$(cat "$dir.head")" ;;
  repos/*/deployments\\?environment=github-pages\\&per_page=10)
    if [ -f "$dir.none" ]; then printf '[]\\n'; exit 0; fi
    printf '[{"id":7,"sha":"%s","created_at":"%s"}]\\n' "$(cat "$dir.sha")" "$(date -u -d "@$(( $(date -u +%s) - $(cat "$dir.age") * 3600 ))" +%Y-%m-%dT%H:%M:%SZ)" ;;
  repos/*/deployments/7/statuses\\?per_page=100)
    printf '[{"id":2,"state":"%s"}]\\n' "$(cat "$dir.state")" ;;
  repos/*/compare/*)
    if [ -n "$FAKE_COMPARE_FAIL" ]; then echo "gh: Not Found" >&2; exit 1; fi
    printf '{"status":"%s"}\\n' "$FAKE_COMPARE" ;;
  *) echo "unexpected gh call: $*" >&2; exit 3 ;;
esac
`);
    chmodSync(join(bin, "gh"), 0o755);
    // The pass reads the real scripts/check-links.sh, so the sibling repos it
    // checks are the ones that file names — the fixtures cover them all, and
    // a new PROJECT_SITES entry is checked automatically.
    const sites = projectSiteRepos(readFileSync(CHECKER, "utf8"));
    assert.ok(sites.length >= 2, `could not read PROJECT_SITES from scripts/check-links.sh (found ${JSON.stringify(sites)})`);
    const writeSites = (perRepo) => {
      rmSync(fixtures, { recursive: true, force: true });
      mkdirSync(fixtures);
      for (const { repo } of sites) {
        const f = perRepo[repo] ?? {};
        const base = join(fixtures, repo.replace(/[-/]/g, "_"));
        if (f.gone) writeFileSync(`${base}.gone`, "1");
        if (f.none) writeFileSync(`${base}.none`, "1");
        writeFileSync(`${base}.head`, f.head ?? HEAD);
        writeFileSync(`${base}.sha`, f.sha ?? HEAD);
        writeFileSync(`${base}.state`, f.state ?? "success");
        writeFileSync(`${base}.age`, String(f.ageHours ?? 1));
      }
    };
    const run = () => spawnSync(process.execPath, [TOOL, "--siblings"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, FAKE_DIR: fixtures, FAKE_COMPARE: "ahead" },
    });

    writeSites({});
    const ok = run();
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    for (const { repo } of sites) {
      assert.match(ok.stdout, new RegExp(`${repo}: github-pages deployment ${HEAD} \\(success, `), ok.stdout);
    }

    // One sibling stalled behind its own main (the #511 shape): the other
    // stays green, and both are still probed before the pass fails.
    const [stalledRepo, healthyRepo] = [sites[0].repo, sites[1].repo];
    writeSites({ [stalledRepo]: { sha: OLD, ageHours: 50 } });
    const stalled = run();
    assert.equal(stalled.status, 1, stalled.stdout + stalled.stderr);
    assert.match(stalled.stdout, new RegExp(`::error::${stalledRepo.replace(/\//g, "\\/")}: Pages is serving .* \\(50 h old, limit 48 h\\)`));
    assert.match(stalled.stdout, new RegExp(`${healthyRepo.replace(/\//g, "\\/")}: github-pages deployment ${HEAD} \\(success, `));

    // A sibling whose main HEAD cannot be read (repo gone or branch renamed)
    // is reported, not crashed on.
    writeSites({ [healthyRepo]: { gone: true } });
    const gone = run();
    assert.equal(gone.status, 1, gone.stdout + gone.stderr);
    assert.match(gone.stdout, new RegExp(`::error::${healthyRepo.replace(/\//g, "\\/")}: could not read the main HEAD of ${healthyRepo.replace(/\//g, "\\/")}`));
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

// The sibling pass can now fail the job on a stalled sibling deploy; the
// availability runbook's triage table must tell the on-call what that symptom
// is and where to fix it (the sibling repo, not this one).
export function runbookSiblingProblems(markdown) {
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /sibling deploy check fails/i.test(l) && /stalled behind/i.test(l))) {
    return ["runbooks/availability-failure.md has no triage row for a sibling project-site deploy stalled behind its main (the --siblings pass now fails on it)"];
  }
  return [];
}

test("fixture: a triage row for a sibling deploy stalled behind its main passes; a missing row is reported", () => {
  const row = "# Runbook\n\n| Symptom | Cause | Action |\n|---|---|---|\n| Sibling deploy check fails: a project site's deployment is stalled behind that sibling repo's main | the sibling's Pages build stopped | triage in that repo |\n";
  assert.deepEqual(runbookSiblingProblems(row), []);
  const missing = "runbooks/availability-failure.md has no triage row for a sibling project-site deploy stalled behind its main (the --siblings pass now fails on it)";
  assert.deepEqual(runbookSiblingProblems("# Runbook\n\n| Symptom | Cause |\n|---|---|\n| 5xx | degradation |\n"), [missing]);
  assert.deepEqual(runbookSiblingProblems("The sibling pass may fail, but only in prose.\n"), [missing]);
});

test("check-links.sh: every PROJECT_SITES prefix names the sibling Pages repo that serves it", () => {
  const sites = projectSiteRepos(readFileSync(CHECKER, "utf8"));
  assert.ok(sites.length >= 2, `PROJECT_SITES in scripts/check-links.sh is empty; the --siblings pass needs at least one entry`);
  for (const { prefix, repo } of sites) {
    assert.match(prefix, /^\/[^\s/]+\/$/, `${prefix} is not a /-delimited directory prefix`);
    assert.match(repo ?? "", /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/,
      `${prefix} carries no "# owner/repo" comment naming the sibling repo whose Pages deployment the --siblings pass checks; add one (scripts/deploy-freshness.mjs reads it)`);
  }
});

test("runbooks/availability-failure.md covers a sibling project-site deploy stalled behind its main", () => {
  assert.deepEqual(runbookSiblingProblems(readFileSync(RUNBOOK, "utf8")), []);
});

test("links.yml: the availability job runs the deploy-freshness step with the permissions and inputs it needs", () => {
  assert.deepEqual(wiringProblems(readFileSync(WORKFLOW, "utf8")), [],
    "the deploy-freshness wiring in .github/workflows/links.yml drifted; update the workflow or scripts/deploy-freshness.mjs's wiringProblems");
});

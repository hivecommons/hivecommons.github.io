#!/usr/bin/env node
// Static gate keeping .github/workflows/links.yml and README.md in step with the
// gates that live under scripts/. The workflow's `test` job picks up every
// `*.test.mjs` through one glob, but the shell gates and their self-tests are
// listed by hand, one `run:` step each — so a new `check-*.sh` or `*.test.sh`
// that nobody wires in is committed, documented, green locally and never run
// in CI. Likewise a `.mjs` file that uses node:test but is not named
// `*.test.mjs` is skipped by the glob without a word, a shell script whose
// executable bit was lost fails only at run time, and README `## Checks` and the
// pull request template's `## Checks run locally` are the only inventories a
// contributor reads. The shellcheck step over those shell scripts (#468) is
// pinned too, or deleting it would merge green. CONTRIBUTING.md's
// `### Required status checks` list is pinned to the jobs that run on every
// PR/push (#515): the branch protection rule lives in repository settings,
// not in the tree, so that list is its only in-repo record — without the pin
// a job added to links.yml merges green while the merge still gates on the
// old set. The same list is pinned to runbooks/release-rollback.md's
// `## Contain / fix forward` route (#587): that section is read mid-incident
// by a responder landing a fix, so it must take the pull request route (a
// commit pushed straight to `main` carries no check results and is rejected)
// and name every required check. Each rule has a fixture self-test.
// Zero dependencies.
// Usage: node --test scripts/ci-wiring.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runsOnEveryPrPush } from "./actions-if.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const README = join(ROOT, "README.md");
const PR_TEMPLATE = join(ROOT, ".github", "pull_request_template.md");
const RUNBOOK = join(ROOT, "runbooks", "release-rollback.md");
const NODE_GLOB = "node --test scripts/*.test.mjs";
const SHELL_LINT = "shellcheck make-redirects.sh scripts/*.sh";

// --- parsing ---------------------------------------------------------------

// The `jobs:` block split into { name, body } entries, each body the text
// indented under the job name.
export function workflowJobs(yaml) {
  const jobs = /^jobs:\s*$([\s\S]*)/m.exec(yaml);
  if (!jobs) return [];
  const out = [];
  for (const m of jobs[1].matchAll(/^\s{2}([A-Za-z0-9_-]+):\s*$([\s\S]*?)(?=^\s{2}[A-Za-z0-9_-]+:\s*$|(?![\s\S]))/gm)) {
    out.push({ name: m[1], body: m[2] });
  }
  return out;
}

// Every `run:` command in a job body: single-line values and `run: |` blocks,
// each block returned as one string.
export function runCommands(body) {
  const out = [];
  for (const m of body.matchAll(/^(\s*)(?:-\s+)?run:[ \t]*(\|-?|>-?)?[ \t]*(.*)$/gm)) {
    if (m[2]) {
      const after = body.slice(m.index + m[0].length);
      // `*` always matches, so an empty block scalar yields "" here.
      const block = /^((?:[ \t]*\r?\n|[ \t]+\S.*\r?\n?)*)/.exec(after)[1];
      const lines = block.split(/\r?\n/).filter((l) => l.trim());
      const indent = Math.min(...lines.map((l) => /^\s*/.exec(l)[0].length));
      out.push(lines.map((l) => l.slice(indent)).join("\n"));
    } else {
      out.push(m[3].trim());
    }
  }
  return out;
}

// A job is gated when its `if:` can skip it on a push or pull_request. An `if:` that
// only trims schedule/dispatch events (so a frequent cron runs one job alone) is not.
export function isGatedByCondition(body) {
  const cond = /^\s{4}if:[ \t]*(\S.*)$/m.exec(body)?.[1].trim();
  return !runsOnEveryPrPush(cond);
}

// Scripts under scripts/, classified.
export function classifyScripts(names) {
  return {
    shellTests: names.filter((n) => n.endsWith(".test.sh")).sort(),
    shellGates: names.filter((n) => n.endsWith(".sh") && !n.endsWith(".test.sh")).sort(),
    nodeTests: names.filter((n) => n.endsWith(".test.mjs")).sort(),
    otherNode: names.filter((n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs")).sort(),
  };
}

// --- rules -----------------------------------------------------------------

// Which `run:` commands, across all unconditional jobs, mention a script.
function invocations(jobs, script) {
  const out = [];
  for (const job of jobs) {
    for (const cmd of runCommands(job.body)) {
      if (new RegExp(`(^|[\\s"'=])scripts/${script.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[\\s"'])`, "m").test(cmd)) out.push({ job: job.name, gated: isGatedByCondition(job.body) });
    }
  }
  return out;
}

export function wiringProblems(yaml, { scripts, readme, prTemplate, nodeSources = {} }) {
  const problems = [];
  const jobs = workflowJobs(yaml);
  if (!jobs.length) return ["links.yml has no jobs"];
  const { shellTests, shellGates, nodeTests, otherNode } = classifyScripts(scripts);

  const globRuns = jobs.flatMap((j) => runCommands(j.body).filter((c) => c.split("\n").some((l) => l.trim() === NODE_GLOB)).map(() => j));
  if (!globRuns.length) problems.push(`no job runs \`${NODE_GLOB}\` (every scripts/*.test.mjs gate depends on that one step)`);
  else if (globRuns.some((j) => isGatedByCondition(j.body))) problems.push(`the job running \`${NODE_GLOB}\` carries an \`if:\`, so node gates can be skipped`);

  // Exact match, so `|| true` or a --severity that hides findings does not count.
  const lintJobs = jobs.filter((j) => runCommands(j.body).includes(SHELL_LINT));
  if (!lintJobs.length) problems.push(`no job runs \`${SHELL_LINT}\` (nothing else statically analyzes the shell gates)`);
  else if (lintJobs.every((j) => isGatedByCondition(j.body))) problems.push(`\`${SHELL_LINT}\` runs only in conditional jobs (${lintJobs.map((j) => j.name).join(", ")})`);

  for (const gate of shellGates) {
    const runs = invocations(jobs, gate);
    if (!runs.length) problems.push(`scripts/${gate} is a gate but no links.yml step runs it`);
    else if (runs.every((r) => r.gated)) problems.push(`scripts/${gate} runs only in conditional jobs (${runs.map((r) => r.job).join(", ")})`);
    const selfTest = gate.replace(/\.sh$/, ".test.sh");
    if (!shellTests.includes(selfTest)) problems.push(`scripts/${gate} has no self-test scripts/${selfTest}`);
  }
  for (const t of shellTests) {
    const runs = invocations(jobs, t);
    if (!runs.length) problems.push(`scripts/${t} is a self-test but no links.yml step runs it`);
    else if (runs.every((r) => r.gated)) problems.push(`scripts/${t} runs only in conditional jobs (${runs.map((r) => r.job).join(", ")})`);
  }
  for (const n of otherNode) {
    if (/from\s+["']node:test["']/.test(nodeSources[n] ?? "")) problems.push(`scripts/${n} imports node:test but is not named *.test.mjs, so \`${NODE_GLOB}\` never runs it`);
  }
  for (const n of nodeTests) {
    if (!/from\s+["']node:test["']/.test(nodeSources[n] ?? "")) problems.push(`scripts/${n} is named like a gate but does not import node:test`);
  }

  if (readme !== undefined) {
    const checks = /^## Checks\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(readme)?.[1];
    if (checks === undefined) problems.push("README.md has no `## Checks` section");
    else {
      for (const s of [...shellGates, ...shellTests, ...nodeTests]) {
        if (!checks.includes(`scripts/${s}`)) problems.push(`README.md \`## Checks\` does not describe scripts/${s}`);
      }
    }
  }
  // The PR template's checklist is what a contributor actually runs before
  // opening a PR; the node gates are one glob there, the shell gates and
  // self-tests are listed by hand, exactly like the links.yml steps above.
  if (prTemplate !== undefined) {
    const local = /^## Checks run locally\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(prTemplate)?.[1];
    if (local === undefined) problems.push(".github/pull_request_template.md has no `## Checks run locally` section");
    else {
      if (!local.includes(NODE_GLOB)) problems.push(`.github/pull_request_template.md \`## Checks run locally\` does not list \`${NODE_GLOB}\``);
      if (!local.includes(SHELL_LINT)) problems.push(`.github/pull_request_template.md \`## Checks run locally\` does not list \`${SHELL_LINT}\``);
      for (const s of [...shellGates, ...shellTests]) {
        if (!local.includes(`scripts/${s}`)) problems.push(`.github/pull_request_template.md \`## Checks run locally\` does not list scripts/${s}`);
      }
    }
  }
  return problems;
}

export function triggerProblems(yaml) {
  const problems = [];
  const on = /^on:\s*$([\s\S]*?)(?=^\S)/m.exec(yaml)?.[1] ?? "";
  if (!/^\s{2}pull_request:/m.test(on)) problems.push("links.yml does not run on pull_request");
  const push = /^\s{2}push:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(on)?.[1] ?? "";
  if (!/branches:\s*\[\s*main\s*\]/.test(push) && !/branches:\s*\n\s*-\s*main\b/.test(push)) problems.push("links.yml does not run on push to main (README promises a same-named baseline there)");
  return problems;
}

// A `run:` command (possibly a multi-line block) that invokes node or npx —
// the interpreters whose major a setup-node pin governs.
const NODE_CMD = /^(?:node|npx)\s+\S/;
function invokesNode(cmd) {
  return cmd.split("\n").some((l) => NODE_CMD.test(l.trim()));
}

// Every workflow job that both uses `actions/setup-node` and runs a `node`/
// `npx` command must pin an explicit numeric Node major with that step, placed
// before the first such command, so a runner-image update cannot move node:test
// (and the V8 coverage JSON coverage-floor parses) onto another major
// unreviewed. The job running the node test glob must carry the step at all:
// every scripts/*.test.mjs gate depends on that one job's Node. When
// CONTRIBUTING.md is passed, each pinned major must be one it names, so local
// runs match CI — a setup-node step in any other job used to be invisible to
// this rule, which is how the viewport job drifted to Node 24 while every
// other gate ran 26 (#447).
export function nodePinProblems(yaml, contributing) {
  const problems = [];
  const jobs = workflowJobs(yaml);
  const globJob = jobs.find((j) => runCommands(j.body).some((c) => c.split("\n").some((l) => l.trim() === NODE_GLOB)));
  for (const job of jobs) {
    // One chunk per `- ` step item under `steps:`.
    const steps = job.body.split(/^(?=\s+-\s)/m).filter((s) => /^\s+-\s/.test(s));
    const setupAt = steps.findIndex((s) => /^\s+-\s+uses:\s*["']?actions\/setup-node@/.test(s));
    const nodeAt = steps.findIndex((s) => runCommands(s).some(invokesNode));
    if (setupAt < 0) {
      if (job === globJob) problems.push(`job \`${job.name}\` runs \`${NODE_GLOB}\` without an actions/setup-node step, so Node is whatever the runner image ships`);
      continue; // only the glob job must carry the step; other jobs are wiringProblems' to catch
    }
    if (nodeAt < 0) continue; // setup-node but no node/npx command: nothing runs on the pinned major
    if (setupAt > nodeAt) problems.push(`job \`${job.name}\`: the actions/setup-node step comes after its first \`node\`/\`npx\` command`);
    const version = /^\s*node-version:\s*["']?(\d+)(?:\.\d+){0,2}["']?\s*(?:#.*)?$/m.exec(steps[setupAt])?.[1];
    if (!version) {
      problems.push(`job \`${job.name}\`: actions/setup-node has no explicit numeric \`node-version:\` (e.g. "26"; lts/* and node-version-file floats do not count)`);
    } else if (contributing !== undefined && !new RegExp(`Node\\.js ${version}(?!\\d)`).test(contributing)) {
      problems.push(`CONTRIBUTING.md does not name Node.js ${version}, the major job \`${job.name}\` pins`);
    }
  }
  return problems;
}

// The jobs that run on every pull request are the merge gates: branch
// protection on `main` is what turns a red `build` or `viewport` into a
// blocked merge (#515), and that rule lives in repository settings, not in
// the tree — CONTRIBUTING.md's `### Required status checks` list is its only
// in-repo record. This rule pins the list to the workflow: it must name
// every job that runs on every PR/push, and nothing else, so a job added to
// links.yml cannot merge without the list (and the rule it records) being
// updated too.

// The checks CONTRIBUTING.md's `### Required status checks` section lists, or
// undefined when the section is missing.
export function requiredChecksList(contributing) {
  const section = /^### Required status checks\s*$([\s\S]*?)(?=^#{2,3} |(?![\s\S]))/m.exec(contributing)?.[1];
  return section === undefined ? undefined : [...section.matchAll(/^- `([A-Za-z0-9_-]+)`[ \t]*$/gm)].map((m) => m[1]);
}

export function requiredChecksProblems(yaml, contributing) {
  const listed = requiredChecksList(contributing);
  if (listed === undefined) return ["CONTRIBUTING.md has no `### Required status checks` section"];
  const gates = workflowJobs(yaml).filter((j) => !isGatedByCondition(j.body)).map((j) => j.name);
  const problems = [];
  for (const job of gates) {
    if (!listed.includes(job)) problems.push(`CONTRIBUTING.md \`### Required status checks\` does not list \`${job}\``);
  }
  for (const name of listed) {
    if (!gates.includes(name)) problems.push(`\`${name}\` is listed in CONTRIBUTING.md \`### Required status checks\` but no links.yml job of that name runs on every pull request`);
  }
  return problems;
}

// runbooks/release-rollback.md's `## Contain / fix forward` is the route a
// responder follows mid-incident (#587): `main`'s branch protection requires
// every check CONTRIBUTING.md lists, so a revert pushed straight to `main`
// has no check results and is rejected — the runbook must route the fix
// through a pull request and name each of those checks, or the responder
// discovers the rejection from a failed push during the incident.
export function rollbackRunbookProblems(runbook, contributing) {
  const listed = requiredChecksList(contributing);
  if (listed === undefined) return ["CONTRIBUTING.md has no `### Required status checks` section"];
  const contain = /^## Contain \/ fix forward\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(runbook)?.[1];
  if (contain === undefined) return ["runbooks/release-rollback.md has no `## Contain / fix forward` section"];
  const flat = contain.replace(/\s+/g, " ");
  const problems = [];
  if (!/\bpull request\b/.test(flat)) {
    problems.push("runbooks/release-rollback.md `## Contain / fix forward` routes no pull request: `main` requires the listed checks, so a revert or forward fix must merge through one");
  }
  for (const check of listed) {
    if (!flat.includes(`\`${check}\``)) problems.push(`runbooks/release-rollback.md \`## Contain / fix forward\` does not name the \`${check}\` required check`);
  }
  // One sentence, so "push ... to `main`" spread across sentences is not
  // matched; "pushed straight to it", with `main` named earlier, is the
  // wording that passes.
  const direct = /\bpush(?:es|ed)?\b[^.!?]*\bto `main`/.exec(flat);
  if (direct) {
    problems.push(`runbooks/release-rollback.md \`## Contain / fix forward\` tells the responder to push to \`main\` ("${direct[0].trim()}"), which the required checks reject: route it through a pull request`);
  }
  return problems;
}

export function modeProblems(entries) {
  // entries: [{ name, mode }], mode from fs.statSync(...).mode
  return entries.filter((e) => e.name.endsWith(".sh") && !(e.mode & 0o111)).map((e) => `${e.name} is not executable (CI runs it directly)`);
}

// --- fixtures ---------------------------------------------------------------

const YAML = `name: Link check

on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: "17 9 * * 1"

jobs:
  availability:
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    steps:
      - name: probe
        run: |
          for url in https://a.test/ \\
                     https://a.test/x/; do
            curl "$url"
          done

  links:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@sha
      - name: Check links
        run: scripts/check-links.sh \${{ 'x' || '--external-warn' }}

  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@sha
      - name: Lint shell scripts
        run: shellcheck make-redirects.sh scripts/*.sh
      - name: Self-test check-links
        run: scripts/check-links.test.sh
      - name: Self-test check-redirects
        run: scripts/check-redirects.test.sh
      - name: Self-test page scripts
        run: node --test scripts/*.test.mjs

  redirects:
    runs-on: ubuntu-latest
    steps:
      - name: Check redirects
        run: scripts/check-redirects.sh
`;

const SCRIPTS = ["check-links.sh", "check-links.test.sh", "check-redirects.sh", "check-redirects.test.sh", "page-x.test.mjs"];
const SOURCES = { "page-x.test.mjs": 'import { test } from "node:test";\n' };
const PR_TEMPLATE_OK = `## Summary\n\n## Checks run locally\n\n- [ ] \`node --test scripts/*.test.mjs\`\n- [ ] \`shellcheck make-redirects.sh scripts/*.sh\`\n- [ ] \`scripts/check-links.sh --external-warn\`\n- [ ] \`scripts/check-links.test.sh\`\n- [ ] \`scripts/check-redirects.test.sh\`\n- [ ] \`scripts/check-redirects.sh\`\n\n## Checklist\n`;
const README_OK = `# Site\n\n## Checks\n\n- \`scripts/check-links.sh\` — a\n- \`scripts/check-links.test.sh\` — b\n- \`scripts/check-redirects.sh\` — c\n- \`scripts/check-redirects.test.sh\` — d\n- \`node --test scripts/page-x.test.mjs\` — e\n\n## Next\n`;

test("fixture: jobs, run commands (inline and block) and if: gating are parsed", () => {
  const jobs = workflowJobs(YAML);
  assert.deepEqual(jobs.map((j) => j.name), ["availability", "links", "test", "redirects"]);
  assert.ok(isGatedByCondition(jobs[0].body));
  assert.ok(!isGatedByCondition(jobs[2].body));
  assert.deepEqual(runCommands(jobs[2].body), [SHELL_LINT, "scripts/check-links.test.sh", "scripts/check-redirects.test.sh", "node --test scripts/*.test.mjs"]);
  const block = runCommands(jobs[0].body);
  assert.equal(block.length, 1);
  assert.match(block[0], /^for url in https:\/\/a\.test\/ \\\n\s+https:\/\/a\.test\/x\/; do\n\s+curl "\$url"\ndone$/, "block scalar keeps relative indentation, drops the YAML indent");
  assert.deepEqual(runCommands(jobs[1].body), ["scripts/check-links.sh ${{ 'x' || '--external-warn' }}"]);
  assert.deepEqual(runCommands("      - run: |\n"), [""], "an empty block scalar is one empty command, not a crash");
  assert.deepEqual(workflowJobs("name: x\n"), []);
});

test("fixture: a workflow with no jobs or no triggers is reported, not passed vacuously", () => {
  assert.deepEqual(wiringProblems("name: x\n", { scripts: SCRIPTS, readme: README_OK, prTemplate: PR_TEMPLATE_OK, nodeSources: SOURCES }), ["links.yml has no jobs"]);
  assert.deepEqual(triggerProblems("name: x\njobs:\n"), [
    "links.yml does not run on pull_request",
    "links.yml does not run on push to main (README promises a same-named baseline there)",
  ]);
  const noPush = YAML.replace("  push:\n    branches: [main]\n", "");
  assert.deepEqual(triggerProblems(noPush), ["links.yml does not run on push to main (README promises a same-named baseline there)"]);
});

test("fixture: a fully wired workflow, script set, README and PR template pass", () => {
  assert.deepEqual(wiringProblems(YAML, { scripts: SCRIPTS, readme: README_OK, prTemplate: PR_TEMPLATE_OK, nodeSources: SOURCES }), []);
  assert.deepEqual(triggerProblems(YAML), []);
});

test("fixture: an unwired gate, an unwired self-test and a gate without a self-test are reported", () => {
  const scripts = [...SCRIPTS, "check-fonts.sh", "check-fonts.test.sh", "check-orphans.sh"];
  const problems = wiringProblems(YAML, { scripts, readme: undefined, nodeSources: SOURCES });
  assert.ok(problems.includes("scripts/check-fonts.sh is a gate but no links.yml step runs it"));
  assert.ok(problems.includes("scripts/check-fonts.test.sh is a self-test but no links.yml step runs it"));
  assert.ok(problems.includes("scripts/check-orphans.sh has no self-test scripts/check-orphans.test.sh"));
  assert.ok(problems.includes("scripts/check-orphans.sh is a gate but no links.yml step runs it"));
});

test("fixture: a script mentioned only as a substring of another path does not count as wired", () => {
  const yaml = YAML.replace("run: scripts/check-redirects.sh", "run: scripts/check-redirects.sh.bak");
  const problems = wiringProblems(yaml, { scripts: SCRIPTS, nodeSources: SOURCES });
  assert.ok(problems.includes("scripts/check-redirects.sh is a gate but no links.yml step runs it"), problems.join("\n"));
});

test("fixture: a gate that runs only inside a conditional job is reported", () => {
  const yaml = YAML.replace("  redirects:\n    runs-on", "  redirects:\n    if: github.event_name == 'schedule'\n    runs-on");
  const problems = wiringProblems(yaml, { scripts: SCRIPTS, nodeSources: SOURCES });
  assert.ok(problems.includes("scripts/check-redirects.sh runs only in conditional jobs (redirects)"), problems.join("\n"));
});

test("fixture: the node glob step is required and must be unconditional", () => {
  const gone = YAML.replace("        run: node --test scripts/*.test.mjs\n", "");
  assert.ok(wiringProblems(gone, { scripts: SCRIPTS, nodeSources: SOURCES }).some((p) => p.startsWith("no job runs `node --test scripts/*.test.mjs`")));
  const gated = YAML.replace("  test:\n    runs-on", "  test:\n    if: github.event_name == 'push'\n    runs-on");
  assert.ok(wiringProblems(gated, { scripts: SCRIPTS, nodeSources: SOURCES }).some((p) => p.includes("carries an `if:`")));
  const opaque = YAML.replace("  test:\n    runs-on", "  test:\n    if: contains(github.ref, 'main')\n    runs-on");
  assert.ok(wiringProblems(opaque, { scripts: SCRIPTS, nodeSources: SOURCES }).some((p) => p.includes("carries an `if:`")));
  const enumerated = YAML.replace("node --test scripts/*.test.mjs", "node --test scripts/page-x.test.mjs");
  assert.ok(wiringProblems(enumerated, { scripts: SCRIPTS, nodeSources: SOURCES }).some((p) => p.startsWith("no job runs `node --test scripts/*.test.mjs`")));
});

test("fixture: the shellcheck step is required, unweakened and unconditional", () => {
  const missing = `no job runs \`${SHELL_LINT}\` (nothing else statically analyzes the shell gates)`;
  const check = (yaml) => wiringProblems(yaml, { scripts: SCRIPTS, nodeSources: SOURCES });
  assert.deepEqual(check(YAML.replace(`        run: ${SHELL_LINT}\n`, "")), [missing]);
  assert.deepEqual(check(YAML.replace(SHELL_LINT, `${SHELL_LINT} || true`)), [missing]);
  assert.deepEqual(check(YAML.replace(SHELL_LINT, "shellcheck --severity=error make-redirects.sh scripts/*.sh")), [missing]);
  const gated = check(YAML.replace("  test:\n    runs-on", "  test:\n    if: github.event_name == 'schedule'\n    runs-on"));
  assert.ok(gated.includes(`\`${SHELL_LINT}\` runs only in conditional jobs (test)`), gated.join("\n"));
  const unlisted = wiringProblems(YAML, { scripts: SCRIPTS, prTemplate: PR_TEMPLATE_OK.replace(SHELL_LINT, ""), nodeSources: SOURCES });
  assert.deepEqual(unlisted, [`.github/pull_request_template.md \`## Checks run locally\` does not list \`${SHELL_LINT}\``]);
});

test("fixture: an `if:` that only trims schedule/dispatch events leaves the job unconditional for PR/push", () => {
  const trim = "github.event_name != 'schedule' || github.event.schedule == '17 9 * * 1'";
  const yaml = YAML.replace("  test:\n    runs-on", `  test:\n    if: ${trim}\n    runs-on`)
    .replace("  redirects:\n    runs-on", "  redirects:\n    if: github.event_name != 'workflow_dispatch'\n    runs-on");
  assert.deepEqual(wiringProblems(yaml, { scripts: SCRIPTS, nodeSources: SOURCES }), []);
  assert.equal(isGatedByCondition(`    if: ${trim}\n    runs-on: x\n`), false);
  assert.equal(isGatedByCondition("    if: github.event_name != 'schedule'\n    runs-on: x\n"), false);
  assert.equal(isGatedByCondition("    if: (github.event_name != 'workflow_dispatch') || github.event_name == 'push'\n    runs-on: x\n"), false);
  assert.equal(isGatedByCondition("    if: github.event_name == 'schedule'\n    runs-on: x\n"), true);
  assert.equal(isGatedByCondition("    if: github.event_name != 'pull_request'\n    runs-on: x\n"), true);
  assert.equal(isGatedByCondition("    if: github.event_name != 'schedule' && github.ref == 'refs/heads/main'\n    runs-on: x\n"), true);
  assert.equal(isGatedByCondition("    if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'\n    runs-on: x\n"), true);
  assert.equal(isGatedByCondition("    runs-on: x\n"), false);
});

test("fixture: node:test files outside the glob, and glob-named files without node:test, are reported", () => {
  const scripts = [...SCRIPTS, "helpers.mjs", "page-y.test.mjs"];
  const sources = { ...SOURCES, "helpers.mjs": 'import { test } from "node:test";\n', "page-y.test.mjs": "export const x = 1;\n" };
  const problems = wiringProblems(YAML, { scripts, nodeSources: sources });
  assert.ok(problems.some((p) => p.startsWith("scripts/helpers.mjs imports node:test but is not named *.test.mjs")));
  assert.ok(problems.includes("scripts/page-y.test.mjs is named like a gate but does not import node:test"));
  const plainHelper = wiringProblems(YAML, { scripts: [...SCRIPTS, "helpers.mjs"], nodeSources: { ...SOURCES, "helpers.mjs": "export const x = 1;\n" } });
  assert.deepEqual(plainHelper, []);
  // A file with no source on record (unreadable, or omitted by the caller) is
  // treated as empty: a helper passes, a *.test.mjs is reported.
  assert.deepEqual(wiringProblems(YAML, { scripts: [...SCRIPTS, "helpers.mjs"], nodeSources: SOURCES }), []);
  assert.deepEqual(wiringProblems(YAML, { scripts: [...SCRIPTS, "page-z.test.mjs"], nodeSources: SOURCES }), ["scripts/page-z.test.mjs is named like a gate but does not import node:test"]);
});

test("fixture: README Checks must exist and name every gate and self-test", () => {
  const noSection = wiringProblems(YAML, { scripts: SCRIPTS, readme: "# Site\n", nodeSources: SOURCES });
  assert.ok(noSection.includes("README.md has no `## Checks` section"));
  const missing = wiringProblems(YAML, { scripts: SCRIPTS, readme: README_OK.replace("- `node --test scripts/page-x.test.mjs` — e\n", ""), nodeSources: SOURCES });
  assert.deepEqual(missing, ["README.md `## Checks` does not describe scripts/page-x.test.mjs"]);
  const elsewhere = wiringProblems(YAML, { scripts: SCRIPTS, readme: README_OK.replace("- `node --test scripts/page-x.test.mjs` — e\n", "") + "\n`scripts/page-x.test.mjs`\n", nodeSources: SOURCES });
  assert.equal(elsewhere.length, 1, "a mention outside ## Checks does not count");
});

test("fixture: PR template Checks run locally must exist and list the node glob, every shell gate and every self-test", () => {
  const noSection = wiringProblems(YAML, { scripts: SCRIPTS, prTemplate: "## Summary\n\n## Checklist\n", nodeSources: SOURCES });
  assert.deepEqual(noSection, [".github/pull_request_template.md has no `## Checks run locally` section"]);
  const noGlob = wiringProblems(YAML, { scripts: SCRIPTS, prTemplate: PR_TEMPLATE_OK.replace("- [ ] `node --test scripts/*.test.mjs`\n", ""), nodeSources: SOURCES });
  assert.deepEqual(noGlob, [".github/pull_request_template.md `## Checks run locally` does not list `node --test scripts/*.test.mjs`"]);
  const missingGate = wiringProblems(YAML, { scripts: SCRIPTS, prTemplate: PR_TEMPLATE_OK.replace("- [ ] `scripts/check-links.sh --external-warn`\n", ""), nodeSources: SOURCES });
  assert.deepEqual(missingGate, [".github/pull_request_template.md `## Checks run locally` does not list scripts/check-links.sh"]);
  const missingSelfTest = wiringProblems(YAML, { scripts: SCRIPTS, prTemplate: PR_TEMPLATE_OK.replace("- [ ] `scripts/check-redirects.test.sh`\n", ""), nodeSources: SOURCES });
  assert.deepEqual(missingSelfTest, [".github/pull_request_template.md `## Checks run locally` does not list scripts/check-redirects.test.sh"]);
  const elsewhere = wiringProblems(YAML, { scripts: SCRIPTS, prTemplate: PR_TEMPLATE_OK.replace("- [ ] `scripts/check-redirects.test.sh`\n", "") + "\n`scripts/check-redirects.test.sh`\n", nodeSources: SOURCES });
  assert.equal(elsewhere.length, 1, "a mention outside ## Checks run locally does not count");
  const newGate = wiringProblems(YAML.replace("  redirects:\n", "  fonts:\n    runs-on: ubuntu-latest\n    steps:\n      - run: scripts/check-fonts.sh\n      - run: scripts/check-fonts.test.sh\n\n  redirects:\n"), { scripts: [...SCRIPTS, "check-fonts.sh", "check-fonts.test.sh"], prTemplate: PR_TEMPLATE_OK, nodeSources: SOURCES });
  assert.deepEqual(newGate, [
    ".github/pull_request_template.md `## Checks run locally` does not list scripts/check-fonts.sh",
    ".github/pull_request_template.md `## Checks run locally` does not list scripts/check-fonts.test.sh",
  ], "a gate wired into CI but absent from the template is reported, not silently accepted");
  // Individual node gates are run through the glob; naming them one by one is not required.
  assert.deepEqual(wiringProblems(YAML, { scripts: [...SCRIPTS, "page-y.test.mjs"], prTemplate: PR_TEMPLATE_OK, nodeSources: { ...SOURCES, "page-y.test.mjs": SOURCES["page-x.test.mjs"] } }), []);
});

test("fixture: triggers must include pull_request and push to main", () => {
  assert.ok(triggerProblems(YAML.replace("  pull_request:\n", "")).includes("links.yml does not run on pull_request"));
  assert.ok(triggerProblems(YAML.replace("branches: [main]", "branches: [release]")).some((p) => p.includes("push to main")));
  assert.deepEqual(triggerProblems(YAML.replace("branches: [main]", "branches:\n      - main")), []);
});

test("fixture: the node glob job must pin a numeric Node major with setup-node before the glob, and CONTRIBUTING must name it", () => {
  const SETUP = '      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567 # v7.2.0\n        with:\n          node-version: "26"\n';
  const pinned = YAML.replace("      - name: Self-test check-links\n", SETUP + "      - name: Self-test check-links\n");
  assert.notEqual(pinned, YAML, "fixture anchor present");
  const CONTRIB = "they need only Python 3 and Node.js 26, the version CI pins";
  assert.deepEqual(nodePinProblems(pinned, CONTRIB), []);
  assert.deepEqual(nodePinProblems(pinned.replace('"26"', "26.1.0"), CONTRIB), []);
  assert.deepEqual(nodePinProblems(YAML, CONTRIB), ["job `test` runs `node --test scripts/*.test.mjs` without an actions/setup-node step, so Node is whatever the runner image ships"]);
  assert.ok(nodePinProblems(pinned.replace('"26"', "lts/*"), CONTRIB)[0].includes("no explicit numeric `node-version:`"));
  assert.ok(nodePinProblems(pinned.replace('          node-version: "26"\n', ""), CONTRIB)[0].includes("no explicit numeric `node-version:`"));
  // A node-version on another step does not count for setup-node.
  const elsewhere = pinned.replace('        with:\n          node-version: "26"\n', "").replace("        run: scripts/check-links.test.sh\n", '        run: scripts/check-links.test.sh\n        with:\n          node-version: "26"\n');
  assert.ok(nodePinProblems(elsewhere, CONTRIB)[0].includes("no explicit numeric `node-version:`"));
  const late = YAML.replace("        run: node --test scripts/*.test.mjs\n", "        run: node --test scripts/*.test.mjs\n" + SETUP);
  assert.ok(nodePinProblems(late, CONTRIB).some((p) => p.includes("comes after")));
  assert.deepEqual(nodePinProblems(pinned, "Python 3 and Node.js (no npm install)"), ["CONTRIBUTING.md does not name Node.js 26, the major job `test` pins"]);
  assert.deepEqual(nodePinProblems(pinned, "Python 3 and Node.js 260"), ["CONTRIBUTING.md does not name Node.js 26, the major job `test` pins"]);
  assert.deepEqual(nodePinProblems("name: x\n", CONTRIB), [], "a missing glob job is wiringProblems' report");
});

test("fixture: a second setup-node job running node/npx must pin the major CONTRIBUTING names (#447)", () => {
  const SETUP = '      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567 # v7.2.0\n        with:\n          node-version: "26"\n';
  const pinned = YAML.replace("      - name: Self-test check-links\n", SETUP + "      - name: Self-test check-links\n");
  const CONTRIB = "they need only Python 3 and Node.js 26, the version CI pins";
  // The viewport shape: a second job with its own setup-node and node/npx
  // commands, not the node test glob.
  const VIEWPORT = `  viewport:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@sha
      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567 # v7.2.0
        with:
          node-version: "26"
      - name: Install Chromium
        run: npx playwright install --with-deps chromium
      - name: Rendered-viewport layout gate
        run: node scripts/viewport-layout.mjs

`;
  const second = pinned.replace("  redirects:\n", VIEWPORT + "  redirects:\n");
  assert.notEqual(second, pinned, "fixture anchor present");
  assert.deepEqual(nodePinProblems(second, CONTRIB), [], "two jobs pinning the documented major pass");
  // The drift that landed unnoticed: the second job pins another major.
  const drifted = second.replace('          node-version: "26"\n      - name: Install Chromium', '          node-version: "24"\n      - name: Install Chromium');
  assert.notEqual(drifted, second, "fixture anchor present");
  assert.deepEqual(nodePinProblems(drifted, CONTRIB), ["CONTRIBUTING.md does not name Node.js 24, the major job `viewport` pins"]);
  // A second job whose setup-node floats is reported just like the glob job's.
  const floating = second.replace('          node-version: "26"\n      - name: Install Chromium', '          node-version: "lts/*"\n      - name: Install Chromium');
  assert.deepEqual(nodePinProblems(floating, CONTRIB), ['job `viewport`: actions/setup-node has no explicit numeric `node-version:` (e.g. "26"; lts/* and node-version-file floats do not count)']);
  // A setup-node step placed after the job's first node/npx command pins nothing.
  const VIEWPORT_LATE = `  viewport:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@sha
      - name: Install Chromium
        run: npx playwright install --with-deps chromium
      - name: Rendered-viewport layout gate
        run: node scripts/viewport-layout.mjs
      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567 # v7.2.0
        with:
          node-version: "26"

`;
  const lateSecond = pinned.replace("  redirects:\n", VIEWPORT_LATE + "  redirects:\n");
  assert.ok(nodePinProblems(lateSecond, CONTRIB).some((p) => p.includes("comes after")), nodePinProblems(lateSecond, CONTRIB).join("\n"));
  // A job that uses setup-node but runs no node/npx command is out of scope:
  // nothing in it runs on the pinned major.
  const shellOnly = pinned.replace("  redirects:\n", `  shelljob:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567 # v7.2.0
        with:
          node-version: "22"
      - run: scripts/check-redirects.sh

  redirects:
`);
  assert.deepEqual(nodePinProblems(shellOnly, CONTRIB), []);
});

// CONTRIBUTING.md fixture matching the YAML fixture above: the jobs that run
// on every PR/push there are links, redirects and test.
const CONTRIB_OK = `## Before you open a pull request

Local checks prose.

### Required status checks

Branch protection on \`main\` requires:

- \`links\`
- \`redirects\`
- \`test\`

Closing prose.

## Finding something to work on
`;

test("fixture: CONTRIBUTING.md Required status checks names exactly the jobs that run on every PR/push", () => {
  assert.deepEqual(requiredChecksProblems(YAML, CONTRIB_OK), []);
  // Order is irrelevant, and the section may close the file (no next heading).
  const shuffled = CONTRIB_OK.replace("- `links`\n- `redirects`\n- `test`\n", "- `test`\n- `links`\n- `redirects`\n");
  assert.deepEqual(requiredChecksProblems(YAML, shuffled), []);
  assert.deepEqual(requiredChecksProblems(YAML, CONTRIB_OK.replace("\n## Finding something to work on\n", "")), []);
});

test("fixture: a missing section, a missing job and a stale or misspelled entry are reported", () => {
  assert.deepEqual(requiredChecksProblems(YAML, "## Before you open a pull request\n\nLocal checks prose.\n"), ["CONTRIBUTING.md has no `### Required status checks` section"]);
  assert.deepEqual(requiredChecksProblems(YAML, CONTRIB_OK.replace("- `redirects`\n", "")), ["CONTRIBUTING.md `### Required status checks` does not list `redirects`"]);
  assert.deepEqual(requiredChecksProblems(YAML, CONTRIB_OK.replace("- `redirects`\n", "- `redirects-x`\n")), [
    "CONTRIBUTING.md `### Required status checks` does not list `redirects`",
    "`redirects-x` is listed in CONTRIBUTING.md `### Required status checks` but no links.yml job of that name runs on every pull request",
  ]);
});

test("fixture: a job made conditional in links.yml must leave the list, a new unconditional job must join it", () => {
  const conditional = YAML.replace("  redirects:\n    runs-on", "  redirects:\n    if: github.event_name == 'schedule'\n    runs-on");
  assert.deepEqual(requiredChecksProblems(conditional, CONTRIB_OK), [
    "`redirects` is listed in CONTRIBUTING.md `### Required status checks` but no links.yml job of that name runs on every pull request",
  ]);
  const added = YAML.replace("  redirects:\n", "  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: scripts/check-build-output.sh _site\n\n  redirects:\n");
  assert.deepEqual(requiredChecksProblems(added, CONTRIB_OK), ["CONTRIBUTING.md `### Required status checks` does not list `build`"]);
});

// Runbook fixture matching CONTRIB_OK above: its required checks are links,
// redirects and test.
const RUNBOOK_OK = `# Runbook

## Detect

Detect prose.

## Contain / fix forward

The fix is always a revert or forward-fix pull request:

1. Identify the breaking commit: \`git log --oneline -- <affected path>\`.
2. Revert it on a branch and open a pull request against \`main\`. \`main\`
   requires the \`links\`, \`test\` and \`redirects\` checks, so a commit pushed
   straight to it is rejected. Merge once they pass.

## After

After prose.
`;

test("fixture: a runbook that routes a pull request and names every required check passes", () => {
  assert.deepEqual(rollbackRunbookProblems(RUNBOOK_OK, CONTRIB_OK), []);
});

test("fixture: the pre-#587 direct-push wording is reported on every count", () => {
  const before = `## Contain / fix forward

The fix is always a direct revert or forward-fix on \`main\`:

1. Identify the breaking commit: \`git log --oneline -- <affected path>\`.
2. Revert it directly: \`git revert <sha>\` and push to \`main\` (or push a
   forward fix if the revert itself would reintroduce a different problem).
`;
  assert.deepEqual(rollbackRunbookProblems(before, CONTRIB_OK), [
    "runbooks/release-rollback.md `## Contain / fix forward` routes no pull request: `main` requires the listed checks, so a revert or forward fix must merge through one",
    "runbooks/release-rollback.md `## Contain / fix forward` does not name the `links` required check",
    "runbooks/release-rollback.md `## Contain / fix forward` does not name the `redirects` required check",
    "runbooks/release-rollback.md `## Contain / fix forward` does not name the `test` required check",
    'runbooks/release-rollback.md `## Contain / fix forward` tells the responder to push to `main` ("push to `main`"), which the required checks reject: route it through a pull request',
  ]);
});

test("fixture: a check dropped from the runbook's wording is reported, a runbook naming extra checks is not", () => {
  const missing = RUNBOOK_OK.replace("the `links`, `test` and `redirects` checks", "the `links` and `redirects` checks");
  assert.deepEqual(rollbackRunbookProblems(missing, CONTRIB_OK), [
    "runbooks/release-rollback.md `## Contain / fix forward` does not name the `test` required check",
  ]);
  const extra = RUNBOOK_OK.replace("the `links`, `test` and `redirects` checks", "the `links`, `test`, `redirects` and `build` checks");
  assert.deepEqual(rollbackRunbookProblems(extra, CONTRIB_OK), []);
});

test("fixture: a push-to-`main` instruction is reported even beside a pull-request route, and only within one sentence", () => {
  const both = RUNBOOK_OK.replace("Merge once they pass.", "Merge once they pass, or push the revert to `main` when the checks are green.");
  assert.ok(rollbackRunbookProblems(both, CONTRIB_OK).some((p) => p.includes("tells the responder to push to `main`")), rollbackRunbookProblems(both, CONTRIB_OK).join("\n"));
  // "pushed ... to it" with `main` named earlier in the sentence is the passing
  // shape (RUNBOOK_OK above); a push whose target sits in another sentence is
  // not matched.
  const nextSentence = RUNBOOK_OK.replace("Merge once they pass.", "Merge once they pass. Push it, then watch `main`.");
  assert.deepEqual(rollbackRunbookProblems(nextSentence, CONTRIB_OK), []);
});

test("fixture: a missing section, in either file, is reported instead of passing vacuously", () => {
  assert.deepEqual(rollbackRunbookProblems("# Runbook\n\nNo contain section.\n", CONTRIB_OK), ["runbooks/release-rollback.md has no `## Contain / fix forward` section"]);
  assert.deepEqual(rollbackRunbookProblems(RUNBOOK_OK, "## Before you open a pull request\n\nLocal checks prose.\n"), ["CONTRIBUTING.md has no `### Required status checks` section"]);
  // Checks named only outside the section do not count: the responder reads
  // `## Contain / fix forward` mid-incident.
  const elsewhere = `## Detect

\`main\` requires the \`links\`, \`test\` and \`redirects\` checks.

## Contain / fix forward

Revert it on a branch and open a pull request against \`main\`.
`;
  assert.deepEqual(rollbackRunbookProblems(elsewhere, CONTRIB_OK), [
    "runbooks/release-rollback.md `## Contain / fix forward` does not name the `links` required check",
    "runbooks/release-rollback.md `## Contain / fix forward` does not name the `redirects` required check",
    "runbooks/release-rollback.md `## Contain / fix forward` does not name the `test` required check",
  ]);
});

test("fixture: shell scripts without an executable bit are reported", () => {
  assert.deepEqual(modeProblems([{ name: "a.sh", mode: 0o100755 }, { name: "b.mjs", mode: 0o100644 }]), []);
  assert.deepEqual(modeProblems([{ name: "a.sh", mode: 0o100644 }]), ["a.sh is not executable (CI runs it directly)"]);
});

// --- live checks over the committed tree ------------------------------------

const yaml = readFileSync(WORKFLOW, "utf8");
const names = readdirSync(HERE).filter((n) => statSync(join(HERE, n)).isFile());
const nodeSources = Object.fromEntries(names.filter((n) => n.endsWith(".mjs")).map((n) => [n, readFileSync(join(HERE, n), "utf8")]));

test("links.yml: every scripts/ gate and self-test is run by an unconditional step, node gates run through the glob, README Checks and the PR template list them all", () => {
  assert.deepEqual(wiringProblems(yaml, { scripts: names, readme: readFileSync(README, "utf8"), prTemplate: readFileSync(PR_TEMPLATE, "utf8"), nodeSources }), [], "fixing a missing step needs a workflow edit; fixing a README or PR-template gap does not");
});

test("links.yml: every job that runs node/npx on a setup-node pin uses a Node major CONTRIBUTING.md names", () => {
  assert.deepEqual(nodePinProblems(yaml, readFileSync(join(ROOT, "CONTRIBUTING.md"), "utf8")), []);
});

test("CONTRIBUTING.md `### Required status checks` names exactly the links.yml jobs that run on every pull request", () => {
  assert.deepEqual(requiredChecksProblems(yaml, readFileSync(join(ROOT, "CONTRIBUTING.md"), "utf8")), []);
});

test("runbooks/release-rollback.md `## Contain / fix forward` routes a pull request and names every check CONTRIBUTING.md requires (hivecommons.github.io#587)", () => {
  assert.deepEqual(rollbackRunbookProblems(readFileSync(RUNBOOK, "utf8"), readFileSync(join(ROOT, "CONTRIBUTING.md"), "utf8")), []);
});

test("links.yml: runs on pull_request and on push to main", () => {
  assert.deepEqual(triggerProblems(yaml), []);
});

test("scripts/*.sh and make-redirects.sh are executable", () => {
  const entries = [
    ...names.map((n) => ({ name: `scripts/${n}`, mode: statSync(join(HERE, n)).mode })),
    { name: "make-redirects.sh", mode: statSync(join(ROOT, "make-redirects.sh")).mode },
  ];
  assert.deepEqual(modeProblems(entries), []);
});

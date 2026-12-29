#!/usr/bin/env node
// Static gate and fixture self-test for scripts/project-drift.mjs, the
// scheduled project-listing drift check (#494). The fixtures pin every rule
// that decides whether a repository counts as listed (project-card and
// llms.txt name, repository link, homepage link, served site path), the
// shipping filter, the allowlist parser and the tracking-issue bodies; the
// live checks pin that the committed surfaces still parse, that no allowlist
// entry is already listed (a stale entry hides drift), and that links.yml
// still runs the check from a `listing-drift` job that never executes on a
// pull request or push and writes to the issue tracker from scheduled runs
// alone. Zero dependencies.
// Usage: node --test scripts/project-drift.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALLOWLIST_PATH,
  ISSUE_TITLE,
  cardNames,
  commentBody,
  driftRepos,
  isListed,
  isNotFoundError,
  isShipping,
  issueBody,
  linkedRepoNames,
  linkTargets,
  listingSurfaces,
  llmsProjectNames,
  normalizeName,
  parseAllowlist,
  shippingWhy,
  sitePaths,
} from "./project-drift.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const LINKS_YML = join(ROOT, ".github", "workflows", "links.yml");

// --- links.yml job pinning -----------------------------------------------------

// The `jobs:` block split into { name, body } entries, the same local parser
// ci-wiring.test.mjs keeps (importing that file would register its tests a
// second time).
export function workflowJobs(yaml) {
  const jobs = /^jobs:\s*$([\s\S]*)/m.exec(yaml);
  if (!jobs) return [];
  const out = [];
  for (const m of jobs[1].matchAll(/^\s{2}([A-Za-z0-9_-]+):\s*$([\s\S]*?)(?=^\s{2}[A-Za-z0-9_-]+:\s*$|(?![\s\S]))/gm)) {
    out.push({ name: m[1], body: m[2] });
  }
  return out;
}

// The listing-drift job's contract: it must exist, run the check, gate itself
// to the weekly schedule and manual dispatch (a contributor's PR must not run
// it, let alone file issues), authenticate gh with the job's own token, hold
// issues: write for the tracking issue, and pass DRIFT_EVENT so the script
// writes only from scheduled runs.
export function driftJobProblems(yaml) {
  const found = workflowJobs(yaml).find((j) => j.name === "listing-drift");
  if (!found) return ["links.yml has no `listing-drift` job"];
  const problems = [];
  const body = found.body;
  const cond = /^\s{4}if:[ \t]*(.+)$/m.exec(body)?.[1]?.trim() ?? "";
  if (!cond.includes("github.event_name == 'schedule'")) {
    problems.push("`listing-drift`: its `if:` must include github.event_name == 'schedule' — the check reads live org state, not the PR's tree");
  }
  if (!cond.includes("github.event.schedule == '17 9 * * 1'")) {
    problems.push("`listing-drift`: its `if:` must include github.event.schedule == '17 9 * * 1' — only the weekly run reports, not the 6-hourly availability probe");
  }
  if (!cond.includes("github.event_name == 'workflow_dispatch'")) {
    problems.push("`listing-drift`: its `if:` must include github.event_name == 'workflow_dispatch' — a manual dispatch reports without writing issues");
  }
  if (/pull_request|github\.event_name == 'push'/.test(cond)) {
    problems.push("`listing-drift`: its `if:` must never select pull requests or pushes — a contributor's PR must not run the check or file issues");
  }
  const perms = /^\s{4}permissions:\s*$([\s\S]*?)(?=^\s{4}\S|(?![\s\S]))/m.exec(body)?.[1] ?? "";
  if (!/^\s{6}issues:[ \t]*write\b/m.test(perms)) {
    problems.push("`listing-drift`: must grant `permissions: issues: write` — opening, commenting on and closing the tracking issue is all it writes");
  }
  if (!/GH_TOKEN:[ \t]*\$\{\{ github\.token \}\}/.test(body)) {
    problems.push("`listing-drift`: gh must authenticate with the job's own token (GH_TOKEN: ${{ github.token }})");
  }
  if (!/DRIFT_EVENT:[ \t]*\$\{\{ github\.event_name \}\}/.test(body)) {
    problems.push("`listing-drift`: must pass DRIFT_EVENT: ${{ github.event_name }} so the script writes to the issue tracker from scheduled runs alone");
  }
  if (!/node scripts\/project-drift\.mjs/.test(body)) {
    problems.push("`listing-drift`: must run `node scripts/project-drift.mjs`");
  }
  return problems;
}

// --- fixtures --------------------------------------------------------------------

const CARDS_HTML = `
<section class="band band-alt" id="projects">
  <h2>The project family</h2>
  <ul class="track" data-car-track>
    <li class="slide" data-slide>
      <div class="card">
        <h3>Hive <span class="tag">flagship</span></h3>
        <div class="card-actions">
          <a class="card-link" href="https://github.com/hivecommons/hive">Source</a>
        </div>
      </div>
    </li>
    <li class="slide" data-slide>
      <a class="card" href="https://quorum-companion.example">
        <h3>Quorum Companion <span class="tag">prototype</span></h3>
        <span class="card-link">quorum-companion.example</span>
      </a>
    </li>
    <li class="slide" data-slide><div class="card"><p>no heading, not a project</p></div></li>
  </ul>
</section>
<ul><li class="slide" data-slide><a class="card" href="/u"><h3>Other carousel</h3></a></li></ul>`;

const LLMS_TXT = [
  "# Org",
  "",
  "See https://github.com/hivecommons/benchmarks for data. Prose about",
  "https://docs.example/?a=1&amp;b=2 too.",
  "",
  "## Projects",
  "",
  "- [Hive](https://github.com/hivecommons/hive): blurb.",
  "- [Quorum Companion](https://quorum-companion.example): blurb.",
  "- [Last](https://last.example): at EOF",
  "",
  "## Community",
  "",
  "- [Agenda](https://hivecommons.dev/agenda)",
  "- [Foreign](https://foreign.example/x)",
].join("\n");

const HOMEPAGE_HTML = `
<link rel="canonical" href="https://hivecommons.dev/">
<nav><a href="/benchmarks/">Benchmarks</a> <a href="//cdn.example/x">CDN</a></nav>
<iframe src="/software-factory/?speed=1"></iframe><a href="/software-factory/?mode=present">full screen</a>
<a href="https://github.com/hivecommons/benchmarks.">data</a>`;

test("normalizeName drops casing, spacing and separators, and treats absent input as empty", () => {
  assert.equal(normalizeName("Quorum Companion"), "quorumcompanion");
  assert.equal(normalizeName("hivecommons.github.io"), "hivecommonsgithubio");
  assert.equal(normalizeName("Spektacular (Spek)"), "spektacularspek");
  assert.equal(normalizeName(undefined), "");
});

test("cardNames reads each carousel card's badge-free name, skipping heading-less slides and other carousels", () => {
  assert.deepEqual(cardNames(CARDS_HTML), ["Hive", "Quorum Companion"]);
  assert.deepEqual(cardNames('<li class="slide" data-slide><a class="card" href="/u"><h3>Solo</h3></a></li>'), []);
  assert.deepEqual(cardNames("<p>no id at all</p>"), []);
  // The id exists but no <section> opens before it: not found, not a bogus fragment.
  assert.deepEqual(cardNames('<div id="projects"><li class="slide" data-slide><div class="card"><h3>X</h3></div></li></div>'), []);
  // A section opens but never closes after the heading.
  assert.deepEqual(cardNames('<section id="projects"><li class="slide" data-slide><div class="card"><h3>X</h3></div></li>'), []);
});

test("llmsProjectNames reads one name per bullet, strips the alias, stops at the next heading and reports a missing section as empty", () => {
  const withAlias = LLMS_TXT.replace("- [Quorum Companion](https://quorum-companion.example): blurb.", "- [Quorum Companion (QC)](https://quorum-companion.example): blurb.");
  assert.deepEqual(llmsProjectNames(withAlias), ["Hive", "Quorum Companion", "Last"]);
  assert.deepEqual(llmsProjectNames("# Org\n\nNo projects here."), []);
});

test("linkedRepoNames reads repo names from both surfaces, drops trailing punctuation and honors the org argument", () => {
  const names = linkedRepoNames(HOMEPAGE_HTML, LLMS_TXT);
  assert.ok(names.has("benchmarks"), "the bare llms.txt URL and the href with a trailing period both count");
  assert.ok(names.has("hive"));
  assert.ok(!names.has("foreign"), "a foreign org's repository is not this org's");
  assert.deepEqual([...linkedRepoNames('<a href="https://github.com/other/app">', "", "other")], ["app"]);
});

test("linkedRepoNames does not count a link into a repository's issue tracker as listing it (#641)", () => {
  const html = '<a href="https://github.com/hivecommons/site.io/issues/new?template=site_problem.yml">Report</a> <a href="https://github.com/hivecommons/tracker/issues">i</a>';
  assert.deepEqual([...linkedRepoNames(html, "")], []);
  assert.deepEqual([...linkedRepoNames('<a href="https://github.com/hivecommons/hive/issues-dashboard">x</a>', "")], ["hive"]);
});

test("linkTargets collects absolute URLs from hrefs, markdown and bare prose, dropping the site's own root", () => {
  const targets = linkTargets(HOMEPAGE_HTML, LLMS_TXT);
  assert.ok(targets.has("https://github.com/hivecommons/benchmarks"));
  assert.ok(targets.has("https://docs.example/?a=1&b=2"), "entities are decoded and the URL kept whole");
  assert.ok(targets.has("https://foreign.example/x"));
  assert.ok(!targets.has("https://hivecommons.dev"), "the site's own root is not a listing signal");
  assert.ok(!targets.has("/benchmarks/"), "relative hrefs are not absolute URLs");
});

test("sitePaths collects root-relative hrefs and site-origin llms.txt targets, dropping query, fragment, trailing slash and foreign URLs", () => {
  const paths = sitePaths(HOMEPAGE_HTML, LLMS_TXT);
  assert.ok(paths.has("/benchmarks"));
  assert.ok(paths.has("/software-factory"), "the iframe's query string and trailing slash are dropped");
  assert.ok(paths.has("/agenda"), "a site-origin absolute markdown target becomes a path");
  assert.ok(!paths.has("//cdn.example/x"), "protocol-relative hrefs are foreign, not site paths");
});

test("listingSurfaces unions the name, repository, target and path rules", () => {
  const surfaces = listingSurfaces(CARDS_HTML, LLMS_TXT);
  assert.deepEqual([...surfaces.names].sort(), ["hive", "last", "quorumcompanion"]);
  assert.ok(surfaces.repos.has("hive"));
  assert.ok(surfaces.targets.has("https://quorum-companion.example"));
  assert.ok(surfaces.paths.has("/agenda"));
});

test("isShipping requires a public non-fork repository with a release, a homepage or Pages", () => {
  assert.equal(isShipping({ name: "x", hasRelease: true }), true);
  assert.equal(isShipping({ name: "x", has_pages: true }), true);
  assert.equal(isShipping({ name: "x", homepage: "https://x.example" }), true);
  assert.equal(isShipping({ name: "x", fork: true, hasRelease: true }), false, "a fork mirrors upstream; it is not an org project");
  assert.equal(isShipping({ name: "x", archived: true, hasRelease: true }), false);
  assert.equal(isShipping({ name: "x" }), false);
});

test("shippingWhy names the signal that made the repository ship", () => {
  assert.equal(shippingWhy({ hasRelease: true, has_pages: true, homepage: "https://x" }), "has releases");
  assert.equal(shippingWhy({ has_pages: true, homepage: "https://x" }), "serves GitHub Pages");
  assert.equal(shippingWhy({ homepage: "https://x" }), "has a homepage");
});

test("isListed accepts a name, repository-link, homepage-link or served-path match", () => {
  const surfaces = listingSurfaces(CARDS_HTML, LLMS_TXT);
  assert.equal(isListed({ name: "quorum-companion", homepage: "" }, surfaces), true, "the card name matches the repository name once normalized");
  assert.equal(isListed({ name: "hive", homepage: "" }, surfaces), true);
  assert.equal(isListed({ name: "benchmarks", homepage: "" }, surfaces), true, "a repository linked from prose is listed");
  assert.equal(isListed({ name: "unlisted", homepage: "https://quorum-companion.example" }, surfaces), true, "a homepage the site links lists the repository");
  assert.equal(isListed({ name: "unlisted", homepage: "https://hivecommons.dev" }, surfaces), false, "the site's own root as a homepage lists nothing");
  assert.equal(isListed({ name: "agenda", homepage: "" }, surfaces), true, "a repository whose Pages path the site links is listed");
  assert.equal(isListed({ name: "unlisted", homepage: "" }, surfaces), false);
});

test("driftRepos keeps shipping repositories that are neither listed nor allowlisted", () => {
  const surfaces = listingSurfaces(CARDS_HTML, LLMS_TXT);
  const repos = [
    { name: "hive", hasRelease: true },                                    // listed
    { name: "colony", hasRelease: true, description: "enrichment" },      // drift
    { name: "tap", hasRelease: true },                                     // allowlisted
    { name: "internal" },                                                  // not shipping
    { name: "mirror", fork: true, hasRelease: true },                      // fork
  ];
  assert.deepEqual(driftRepos({ repos, surfaces, allowlist: new Set(["tap"]) }), [
    { name: "colony", hasRelease: true, description: "enrichment" },
  ]);
});

test("parseAllowlist keeps one name per line, dropping blank lines and whole-line or trailing comments", () => {
  assert.deepEqual(parseAllowlist("# header\n\nhive-redirect  # utility\n\ntap\n"), ["hive-redirect", "tap"]);
});

test("isNotFoundError recognizes gh's missing-release report and nothing else", () => {
  assert.equal(isNotFoundError("gh: Not Found (HTTP 404)"), true);
  assert.equal(isNotFoundError("gh: Bad credentials (HTTP 401)"), false);
  assert.equal(isNotFoundError(undefined), false);
});

test("issueBody and commentBody list each repository with its shipping signal, the resolution and the run", () => {
  const drift = [
    { name: "colony", description: "enrichment", hasRelease: true, html_url: "https://github.com/hivecommons/colony" },
    { name: "quiet", has_pages: true, html_url: "https://github.com/hivecommons/quiet" },
  ];
  const issue = issueBody(drift, "https://run.example/1");
  assert.match(issue, /shipping repositories in the hivecommons org/);
  assert.match(issue, /- \*\*colony\*\* — enrichment \(ships: has releases; https:\/\/github\.com\/hivecommons\/colony\)/);
  assert.match(issue, /- \*\*quiet\*\* — \(no description\) \(ships: serves GitHub Pages;/);
  assert.match(issue, new RegExp(ALLOWLIST_PATH.replace(/\./g, "\\.")));
  assert.match(issue, /listing-drift` job: https:\/\/run\.example\/1/);
  const comment = commentBody(drift, "https://run.example/2");
  assert.match(comment, /Still unlisted at https:\/\/run\.example\/2:/);
  assert.match(comment, /- \*\*colony\*\*/);
  assert.match(comment, new RegExp(ALLOWLIST_PATH.replace(/\./g, "\\.")));
});

const DRIFT_JOB_YAML = `name: Link check

on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: "17 9 * * 1"
  workflow_dispatch:

permissions:
  contents: read

jobs:
  listing-drift:
    if: github.event_name == 'workflow_dispatch' || (github.event_name == 'schedule' && github.event.schedule == '17 9 * * 1')
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
      issues: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Check the project listing for drift
        env:
          GH_TOKEN: \${{ github.token }}
          DRIFT_EVENT: \${{ github.event_name }}
        run: node scripts/project-drift.mjs

  links:
    runs-on: ubuntu-latest
    steps:
      - run: scripts/check-links.sh
`;

test("fixture: a listing-drift job holding the contract passes", () => {
  assert.deepEqual(driftJobProblems(DRIFT_JOB_YAML), []);
});

test("fixture: a missing job, a PR-gating if:, a missing permission, token, event or invocation are each reported", () => {
  assert.deepEqual(driftJobProblems("name: x\njobs:\n  links:\n    steps:\n      - run: true\n"), ["links.yml has no `listing-drift` job"]);
  const broken = DRIFT_JOB_YAML
    .replace("github.event_name == 'workflow_dispatch' || (github.event_name == 'schedule' && github.event.schedule == '17 9 * * 1')", "github.event_name == 'pull_request' || github.event_name == 'push'")
    .replace("      issues: write\n", "")
    .replace("          GH_TOKEN: \${{ github.token }}\n", "")
    .replace("          DRIFT_EVENT: \${{ github.event_name }}\n", "")
    .replace("run: node scripts/project-drift.mjs", "run: node scripts/other.mjs");
  const problems = driftJobProblems(broken);
  for (const expected of [
    "its `if:` must include github.event_name == 'schedule'",
    "its `if:` must include github.event.schedule == '17 9 * * 1'",
    "its `if:` must include github.event_name == 'workflow_dispatch'",
    "must never select pull requests or pushes",
    "must grant `permissions: issues: write`",
    "gh must authenticate with the job's own token",
    "must pass DRIFT_EVENT",
    "must run `node scripts/project-drift.mjs`",
  ]) {
    assert.ok(problems.some((p) => p.includes(expected)), `${expected} not reported: ${problems.join("\\n")}`);
  }
});

test("fixture: a job without an if: or a permissions block, and a workflow without jobs, are reported", () => {
  const bare = DRIFT_JOB_YAML
    .replace("    if: github.event_name == 'workflow_dispatch' || (github.event_name == 'schedule' && github.event.schedule == '17 9 * * 1')\n", "")
    .replace("    permissions:\n      contents: read\n      issues: write\n", "");
  const problems = driftJobProblems(bare);
  assert.ok(problems.some((p) => p.includes("must include github.event_name == 'schedule'")), problems.join("\\n"));
  assert.ok(problems.some((p) => p.includes("must grant `permissions: issues: write`")), problems.join("\\n"));
  assert.deepEqual(driftJobProblems("name: Link check\n"), ["links.yml has no `listing-drift` job"]);
});

// --- live checks over the committed tree -------------------------------------------

const surfaces = listingSurfaces(
  readFileSync(join(ROOT, "index.html"), "utf8"),
  readFileSync(join(ROOT, "llms.txt"), "utf8"),
);

test("the committed listing surfaces parse: project names, repository links, targets and site paths are all non-empty", () => {
  assert.ok(surfaces.names.size >= 12, `only ${surfaces.names.size} project names parsed from index.html and llms.txt`);
  for (const name of surfaces.names) assert.ok(name, "a project name normalized to the empty string");
  assert.ok(surfaces.names.has("quorumcompanion"), "the Quorum Companion card or bullet no longer parses");
  assert.ok(surfaces.names.has("spektacular"), "the Spektacular card or bullet no longer parses");
  assert.ok(surfaces.repos.has("hive"), "no github.com/hivecommons/ repository link parsed");
  assert.ok(surfaces.targets.size > 0, "no link targets parsed");
  assert.ok(surfaces.paths.has("/software-factory") && surfaces.paths.has("/benchmarks"), "the project-site paths the availability probe serves no longer parse as site paths");
});

test("every allowlist entry is a plausible, unique repository name that is not already listed", () => {
  const entries = parseAllowlist(readFileSync(join(ROOT, ALLOWLIST_PATH), "utf8"));
  assert.ok(entries.length >= 1, "the allowlist is empty");
  assert.equal(new Set(entries).size, entries.length, "the allowlist repeats a repository");
  for (const name of entries) {
    assert.match(name, /^[A-Za-z0-9_.-]+$/, `${name} is not a repository name`);
    assert.equal(
      isListed({ name, homepage: "", has_pages: false }, surfaces),
      false,
      `${name} is allowlisted but the site already lists it — remove the stale entry`,
    );
  }
});

test("links.yml listing-drift job holds its contract, and README names the tracking-issue title the job looks up", () => {
  assert.deepEqual(driftJobProblems(readFileSync(LINKS_YML, "utf8")), []);
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  assert.ok(readme.includes(ISSUE_TITLE), "README.md no longer names the tracking-issue title the listing-drift job opens or comments on");
});

// The runbook is the intake decision guide for the tracking issue the job
// opens; it is registered by this gate (artifact-registry.test.mjs) and kept
// in step with the job's contract the same way availability-probes.test.mjs
// pins runbooks/availability-failure.md.
test("runbooks/project-listing-drift.md names the job, script, allowlist and tracking-issue title it triages", () => {
  const runbook = readFileSync(join(ROOT, "runbooks", "project-listing-drift.md"), "utf8");
  assert.ok(runbook.includes("`listing-drift`"), "the runbook no longer names the listing-drift job — an operator reading the tracking issue cannot find the job that opened it");
  assert.ok(runbook.includes("scripts/project-drift.mjs"), "the runbook no longer names the drift script the job runs");
  assert.ok(runbook.includes(ALLOWLIST_PATH), "the runbook no longer names the allowlist a deliberately unlisted repository is recorded in");
  assert.ok(runbook.includes(ISSUE_TITLE), "the runbook no longer names the tracking-issue title the job opens or comments on");
  // The intake guide must keep both decisions (and only they decide): listing
  // the repository, or recording it as deliberately unlisted.
  assert.match(runbook, /List it:/, "the runbook no longer walks through listing the repository on the site");
  assert.match(runbook, /deliberately unlisted/, "the runbook no longer walks through recording a repository as deliberately unlisted");
});

// Each surface is looked for inside step 1 alone, with line wraps collapsed: a
// mention elsewhere in the runbook does not help someone following the step.
test("runbooks/project-listing-drift.md step 1 names every surface a newly listed project touches", () => {
  const runbook = readFileSync(join(ROOT, "runbooks", "project-listing-drift.md"), "utf8");
  const step = /^1\. \*\*It is a project people should discover\.\*\*[\s\S]*?(?=^2\. )/m.exec(runbook);
  assert.ok(step, "the runbook no longer has a step 1 for listing a project");
  const text = step[0].replace(/\s+/g, " ");
  for (const surface of [
    "`#projects` carousel in `projects/index.html`",
    "`## Projects` section of `llms.txt`",
    "JSON-LD `SoftwareApplication` nodes",
    "`PROJECT_NAMES` in `scripts/carousels.test.mjs`",
    "`story-projects` datalist in `stories/index.html`",
    '"The family also includes ..." sentence in `index.html`',
  ]) {
    assert.ok(text.includes(surface), `step 1 of the runbook no longer names ${surface}`);
  }
  const home = readFileSync(join(ROOT, "index.html"), "utf8");
  assert.ok(home.includes("The family also includes "), "index.html no longer has the family sentence step 1 sends people to — update the runbook");
});

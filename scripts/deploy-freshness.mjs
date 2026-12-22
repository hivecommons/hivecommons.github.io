#!/usr/bin/env node
// Deployment-freshness gate for the live GitHub Pages site (#442, the deferred
// follow-up to #428). The scheduled availability probe in links.yml asserts
// HTTP 200 plus body markers, and a stalled deploy satisfies both: when a Pages
// build fails after merge, or the deployment pipeline stops picking up pushes
// to main, GitHub keeps serving the last successful build and every existing
// check stays green. This tool asks the deployments API for the newest
// `github-pages` deployment and fails unless it (a) succeeded and (b) is
// current: it deployed exactly the commit the run's HEAD names, or a recent
// ancestor of it (within STALENESS_HOURS). A deployment that already matches
// HEAD is healthy however old it is, so a quiet repository is never a false
// positive; one that is merely catching up passes while it stays inside the
// window. A failure flows into the availability-alert tracking issue like any
// probe failure. Zero dependencies; needs `gh` with a token that can read
// deployments. See runbooks/availability-failure.md for recovery.
// The `--siblings` pass applies the same rule to the sibling Pages project repos
// that serve the `PROJECT_SITES` path prefixes on hivecommons.dev (#511): their
// paths satisfy the live probe with the last successful build, and this repo's
// own deploy check cannot see their pipelines. Each sibling's newest
// `github-pages` deployment is compared against that sibling's own `main` HEAD
// (public REST data), so a stalled sibling build serving stale homepage-hero
// iframe content fails the job the same way.
// Usage: GH_REPO=owner/repo HEAD_SHA=<main HEAD sha> node scripts/deploy-freshness.mjs
//        node scripts/deploy-freshness.mjs --siblings
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOUR_MS = 3600 * 1000;

// How long a deployment that is behind main (or still pending) may lag before
// the gate calls it stalled. A Pages deploy normally completes within minutes
// of a push, so 48 h only ever trips on a pipeline that has actually stopped.
export const STALENESS_HOURS = 48;

// The deployment with the highest id, robust to the API's ordering. `deployments`
// is what `GET /repos/{repo}/deployments?environment=github-pages` returned.
export function newestDeployment(deployments) {
  if (!deployments || !deployments.length) return null;
  let newest = deployments[0];
  for (const d of deployments) {
    if ((d.id ?? 0) > (newest.id ?? 0)) newest = d;
  }
  return newest;
}

// The newest status of a deployment, robust to the API's ordering. `statuses`
// is what `GET /repos/{repo}/deployments/{id}/statuses` returned.
export function newestStatus(statuses) {
  if (!statuses || !statuses.length) return null;
  let newest = statuses[0];
  for (const s of statuses) {
    if ((s.id ?? 0) > (newest.id ?? 0)) newest = s;
  }
  return newest;
}

// Problems for one deployment. `deployment` is the newest github-pages
// deployment (or null when the environment has none); `statuses` its statuses;
// `headSha` the main HEAD the deployment is compared against; `compareStatus`
// the compare API's `status` for `deployment.sha...headSha` ("identical",
// "ahead" when the deployment is an ancestor of HEAD, "behind" when the
// deployment is ahead of this run's HEAD — a push raced the probe — or
// "diverged"), undefined when the SHAs are equal so no comparison was made.
export function deploymentProblems({ deployment, statuses, headSha, compareStatus, now = new Date(), staleHours = STALENESS_HOURS }) {
  if (!headSha) return ["no main HEAD SHA to compare the deployment against (set HEAD_SHA)"];
  if (!deployment) return ["the github-pages environment has no deployment on record: the Pages pipeline has never deployed, so the live site cannot be current"];
  const state = newestStatus(statuses)?.state ?? null;
  if (!state) return [`deployment ${deployment.sha} (${deployment.id}) has no status on record, so its outcome cannot be read`];
  const ageHours = (now - new Date(deployment.created_at)) / HOUR_MS;
  // A failed Pages build keeps serving the last successful build (#428): the
  // one failure the pre-merge Jekyll build job cannot see after the fact.
  if (state === "failure" || state === "error") {
    return [`the newest github-pages deployment (${deployment.sha}) is "${state}": a failed Pages build keeps serving the last successful build, so the live site is stale`];
  }
  if (state !== "success" && state !== "pending" && state !== "queued" && state !== "in_progress") {
    return [`the newest github-pages deployment (${deployment.sha}) has an unrecognised status "${state}"; teach scripts/deploy-freshness.mjs what it means`];
  }
  const problems = [];
  // In flight: fine while recent; a build stuck pending past the window is stalled.
  if (state !== "success" && !(ageHours <= staleHours)) {
    problems.push(`the newest github-pages deployment (${deployment.sha}) has been "${state}" for ${Math.floor(ageHours)} h (limit ${staleHours} h): the Pages build is stuck`);
  }
  // The deployment already matches HEAD: healthy however old, so a quiet
  // repository is not a false positive.
  if (deployment.sha === headSha) return problems;
  // The deployment is ahead of this run's HEAD: a push landed between the run
  // triggering and the API read. The site is more current than the reference,
  // not stale.
  if (compareStatus === "behind") return problems;
  if (compareStatus === undefined) {
    problems.push(`the deployed commit ${deployment.sha} differs from main HEAD ${headSha} but no comparison was given`);
    return problems;
  }
  if (compareStatus === "diverged") {
    problems.push(`Pages is serving ${deployment.sha}, which is not in main's history (main is at ${headSha}): the deployment did not come from main`);
    return problems;
  }
  // "ahead": the deployment is an ancestor of HEAD — the deploy is behind, so
  // it may only lag inside the window before the gate calls it stalled (#442).
  if (!(ageHours <= staleHours)) {
    problems.push(`Pages is serving ${deployment.sha} (${Math.floor(ageHours)} h old, limit ${staleHours} h) while main is at ${headSha}: the deployment is stalled or stopped picking up pushes`);
  }
  return problems;
}

// The sibling Pages project repos behind the `PROJECT_SITES` path prefixes of
// scripts/check-links.sh: each array entry carries a trailing `# owner/repo`
// comment naming the repo that serves the prefix on hivecommons.dev. That
// comment is load-bearing — the `--siblings` pass reads it, so a project site
// cannot be added without also naming the repo whose deployments must stay
// fresh (deploy-freshness.test.mjs fails the tree on an entry without one).
// Returns [{ prefix, repo }]; repo is null when the entry's comment is missing
// or names no owner/repo.
export function projectSiteRepos(sh) {
  const arr = /^PROJECT_SITES=\(\s*$([\s\S]*?)^\)\s*$/m.exec(sh);
  if (!arr) return [];
  const out = [];
  for (const line of arr[1].split("\n")) {
    const repo = /#\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/.exec(line)?.[1] ?? null;
    const entry = line.replace(/#.*$/, "").trim()
      .replace(/^(?:"([^"]*)"|'([^']*)')$/, (_, double, single) => double ?? single);
    if (entry) out.push({ prefix: entry, repo });
  }
  return out;
}

// The `availability` job must keep running this gate with the API access it
// needs: the #442 blind spot was exactly a check that did not exist, and
// nothing else notices a dropped step or permission. The sibling pass (#511)
// carries the same rule for the project sites' own repositories.
export function wiringProblems(yaml) {
  const job = /^\s{2}availability:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return ["links.yml has no availability job to carry the deploy-freshness step"];
  const problems = [];
  if (!/run:[^\n]*scripts\/deploy-freshness\.mjs(?!\s*--)/.test(job[1])) {
    problems.push("the availability job does not run scripts/deploy-freshness.mjs: a stalled Pages deploy keeps every check green (#442)");
  }
  if (!/run:[^\n]*scripts\/deploy-freshness\.mjs\s+--siblings/.test(job[1])) {
    problems.push("the availability job does not run scripts/deploy-freshness.mjs --siblings: a stalled sibling project-site deploy serves stale homepage-hero content with every check green (#511)");
  }
  if (!/deployments:\s*read/.test(job[1])) {
    problems.push("the availability job grants no `deployments: read` permission, so the deploy-freshness step cannot read the Pages deployment");
  }
  if (!/HEAD_SHA:\s*\$\{\{ github\.sha \}\}/.test(job[1])) {
    problems.push("the deploy-freshness step does not pass HEAD_SHA: ${{ github.sha }}, the main HEAD the deployment is compared against");
  }
  // Every invocation of the tool needs its own token: the sibling pass reads
  // the siblings' deployments through the same gh calls.
  const runs = (job[1].match(/run:[^\n]*scripts\/deploy-freshness\.mjs[^\n]*/g) ?? []).length;
  const tokens = (job[1].match(/GH_TOKEN:\s*\$\{\{ github\.token \}\}/g) ?? []).length;
  if (tokens < runs) {
    problems.push("a deploy-freshness step does not pass GH_TOKEN: ${{ github.token }}, so its gh calls cannot authenticate");
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const gh = (path) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8" }));

  // The newest github-pages deployment of one repository, its statuses and its
  // compare verdict against headSha, judged by the shared rule above.
  const checkRepository = (repo, headSha) => {
    const deployment = newestDeployment(gh(`repos/${repo}/deployments?environment=github-pages&per_page=10`));
    let statuses = [];
    let compareStatus;
    if (deployment) {
      statuses = gh(`repos/${repo}/deployments/${deployment.id}/statuses?per_page=100`);
      if (deployment.sha !== headSha) {
        try {
          compareStatus = gh(`repos/${repo}/compare/${deployment.sha}...${headSha}`).status;
        } catch {
          // The deployed commit cannot be compared against main at all: it is
          // not verifiably from main's history.
          compareStatus = "diverged";
        }
      }
    }
    return { deployment, statuses, compareStatus, problems: deploymentProblems({ deployment, statuses, headSha, compareStatus }) };
  };
  const report = (repo, { deployment, statuses, compareStatus }, headSha) => {
    const state = newestStatus(statuses)?.state ?? "no status";
    console.log(`${repo}: github-pages deployment ${deployment?.sha ?? "none"} (${state}${deployment ? `, ${deployment.created_at}` : ""}); main HEAD ${headSha}${compareStatus ? ` (deployment ${compareStatus} of HEAD)` : ""}`);
  };

  if (process.argv.includes("--siblings")) {
    // The sibling list is read from the checkout's check-links.sh, the one
    // file that already declares which paths those repos serve (#511).
    const sites = projectSiteRepos(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "check-links.sh"), "utf8"));
    if (!sites.length) {
      console.error("::error::PROJECT_SITES in scripts/check-links.sh is empty; the sibling deploy-freshness pass has nothing to check");
      process.exit(2);
    }
    let failed = 0;
    for (const { prefix, repo } of sites) {
      const problems = [];
      let headSha;
      if (!repo) {
        problems.push(`the PROJECT_SITES entry ${prefix} carries no "# owner/repo" comment naming the sibling Pages repo that serves it, so its deployment cannot be checked`);
      } else {
        try {
          headSha = gh(`repos/${repo}/commits/main`).sha;
        } catch (e) {
          problems.push(`could not read the main HEAD of ${repo} (${String(e.stderr ?? e.message).trim()}): the sibling's deployment cannot be judged current`);
        }
        if (headSha) {
          const checked = checkRepository(repo, headSha);
          problems.push(...checked.problems);
          report(repo, checked, headSha);
        }
      }
      for (const p of problems) console.log(`::error::${repo ?? prefix}: ${p}`);
      failed += problems.length;
    }
    process.exit(failed ? 1 : 0);
  }

  const repo = process.env.GH_REPO;
  const headSha = process.env.HEAD_SHA;
  if (!repo || !headSha) {
    console.error("::error::set GH_REPO=owner/repo and HEAD_SHA=<main HEAD sha>");
    process.exit(2);
  }
  const checked = checkRepository(repo, headSha);
  report(repo, checked, headSha);
  for (const p of checked.problems) console.log(`::error::${p}`);
  process.exit(checked.problems.length ? 1 : 0);
}

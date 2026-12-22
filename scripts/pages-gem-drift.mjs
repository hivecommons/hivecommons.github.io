#!/usr/bin/env node
// Gem-pin drift gate for the CI Jekyll build's toolchain (#520). The `build`
// job in links.yml installs a pinned `github-pages` gem version, so the build
// runs the same Jekyll and plugin versions GitHub Pages deploys with instead
// of resolving the metagem and its dependency tree to whatever rubygems.org
// serves at run time. A pin nothing watches also fails silently in the other
// direction: GitHub upgrades the Pages toolchain on their side, the pin stays
// put, and the "build the site the way Pages does" job quietly stops matching
// production — the mismatch the build job and its byte-compare gate exist to
// catch. This tool reads the pin from the checked-out links.yml (derived from
// the tree, so it cannot rot when the workflow is edited), fetches the
// toolchain versions GitHub publishes for the Pages builder, and fails naming
// both versions when they differ, so the pin rotates deliberately. Runs in
// links.yml's `gem-drift` job on the weekly schedule and manual dispatch
// (never on a PR or push: a GitHub-side toolchain move is not a contributor's
// regression); a failure flows into the weekly-alert tracking issue like any
// weekly failure. Zero dependencies.
// Usage: node scripts/pages-gem-drift.mjs
//        PAGES_VERSIONS_URL=<url> node scripts/pages-gem-drift.mjs (self-test)
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

// Where GitHub publishes the dependency versions the Pages builder runs. The
// self-test points it at a local server; production always wants the real
// endpoint.
export const PAGES_VERSIONS_URL = process.env.PAGES_VERSIONS_URL ?? "https://pages.github.com/versions.json";

// The github-pages version the build job's install line pins, quotes
// stripped, or null when links.yml carries no such pin. The install's flags
// may sit in any order; only a line that installs the `github-pages` gem
// itself counts (not `github-pages-health-check` or another gem named after
// it). The same line shapes workflow-hardening.test.mjs's pin rule; this
// reader must stay able to find the pin or the drift gate fails loudly
// instead of passing vacuously.
export function pinnedGemVersion(yaml) {
  for (const m of yaml.matchAll(/^\s*(?:-\s+)?(?:run:\s+)?gem\s+install\s+(.*)$/mg)) {
    if (!/(?:^|\s)github-pages(?![\w-])/.test(m[1])) continue;
    const spec = /--version(?:=|\s+)("[^"]*"|'[^']*'|[^\s]+)/.exec(m[1])?.[1];
    return spec === undefined ? null : spec.replace(/^["']|["']$/g, "");
  }
  return null;
}

// Problems for one comparison. `pinned` is what links.yml's build job
// installs (null when no pin could be read); `live` is the `github-pages`
// entry of the Pages versions payload (null when the payload carries none —
// GitHub changed its shape). Matching versions pass.
export function driftProblems({ pinned, live }) {
  if (pinned === null) {
    return ["links.yml's build job carries no `gem install github-pages --version <x>` pin the drift gate can read — an unpinned install floats with rubygems.org at run time (#520)"];
  }
  if (live === null || live === undefined) {
    return [`the Pages versions payload carries no \`github-pages\` entry: GitHub changed its shape, so teach scripts/pages-gem-drift.mjs the new one (looked at ${PAGES_VERSIONS_URL})`];
  }
  if (pinned === String(live)) return [];
  return [`the build job pins github-pages ${pinned} while GitHub's Pages builder reports ${live}: bump the --version pin in .github/workflows/links.yml so the CI build keeps matching the deployed toolchain`];
}

// The `gem-drift` job must keep running this gate, gated off PR and push runs
// (drift must not fail a contributor's PR over a GitHub-side toolchain move),
// and the build job must keep the pinned install the gate reads: #520's blind
// spot was exactly a supply-chain edge nothing watched, and nothing else
// notices a dropped job or a removed pin.
export function wiringProblems(yaml) {
  const problems = [];
  const job = /^\s{2}gem-drift:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return ["links.yml has no gem-drift job to carry the pages-gem-drift step"];
  if (!/run:[^\n]*scripts\/pages-gem-drift\.mjs/.test(job[1])) {
    problems.push("the gem-drift job does not run scripts/pages-gem-drift.mjs: a Pages toolchain upgrade would silently diverge the CI build from production (#520)");
  }
  const cond = /^\s{4}if:[ \t]*(.+)$/m.exec(job[1])?.[1];
  if (cond === undefined || !/schedule|workflow_dispatch/.test(cond)) {
    problems.push("the gem-drift job must carry an `if:` selecting the weekly schedule / manual dispatch — drift must not fail a contributor's PR or push run");
  }
  if (pinnedGemVersion(yaml) === null) {
    problems.push("the build job carries no pinned github-pages install for scripts/pages-gem-drift.mjs to read");
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const yaml = readFileSync(join(ROOT, ".github", "workflows", "links.yml"), "utf8");
  let versions;
  try {
    const response = await fetch(PAGES_VERSIONS_URL, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    versions = await response.json();
  } catch (error) {
    console.error(`::error::could not read the Pages toolchain versions from ${PAGES_VERSIONS_URL}: ${error?.message ?? error}`);
    process.exit(2);
  }
  const pinned = pinnedGemVersion(yaml);
  const live = versions["github-pages"] ?? null;
  const problems = driftProblems({ pinned, live });
  console.log(`github-pages pin ${pinned ?? "none"}; Pages toolchain reports ${live ?? "no github-pages entry"}`);
  for (const p of problems) console.log(`::error::${p}`);
  process.exit(problems.length ? 1 : 0);
}

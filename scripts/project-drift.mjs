#!/usr/bin/env node
// Scheduled drift check for the project listing (#494). The project
// cards and llms.txt are the site's declared discovery surface — for people
// and for LLM crawlers — and scripts/llms-txt.test.mjs and
// scripts/jsonld-contract.test.mjs keep the cards, the llms.txt bullets and
// the JSON-LD nodes equal to each other. No gate compares any of them with
// the org's actual repositories, though, so a project that shipped unlisted
// (quorum in #390, Quorum Companion in #477, buzzsaw and forager in #479)
// stayed undiscoverable from hivecommons.dev until someone hand-filed an
// issue after the fact. This tool lists the org's public repositories, keeps
// those that ship (a release, or a docs presence via a homepage or GitHub
// Pages), subtracts the repositories the site already lists — by project-card
// or llms.txt name, by repository link, by homepage link, or by the site path
// a Pages repo serves — and the deliberately unlisted names recorded in
// scripts/project-drift-allowlist.txt, and reports what remains.
//
// Drift is a finding, not a CI failure: the tool exits 0 either way and, on a
// scheduled run (DRIFT_EVENT=schedule), opens or comments on one tracking
// issue so the gap is visible beyond a log line, and closes that issue once
// every shipping repository is listed again — the same tracking-issue
// pattern the availability and weekly-link alerts use. A manual dispatch
// (DRIFT_EVENT=workflow_dispatch) only reports, so running the check by hand
// never writes to the issue tracker. The tool fails (non-zero) only when it
// could not determine the answer: the org listing or a release probe failed,
// or a surface no longer parses.
// Zero dependencies; needs `gh` with a token that can read the org's public
// repositories and, on scheduled runs, write issues.
// Usage: GH_REPO=owner/repo DRIFT_EVENT=schedule RUN_URL=<run url> node scripts/project-drift.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ORG = "hivecommons";
export const SITE_ORIGIN = "https://hivecommons.dev";
export const ISSUE_TITLE = "project listing drift: shipping repositories unlisted on hivecommons.dev";
export const ALLOWLIST_PATH = "scripts/project-drift-allowlist.txt";

// --- surface parsing ----------------------------------------------------------

function decode(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

// A project name compared against repository names: lowercase with every
// non-alphanumeric dropped, so "Quorum Companion" and the repository
// quorum-companion both reduce to "quorumcompanion" whatever casing, spacing
// or separators either side uses.
export function normalizeName(s) {
  return decode(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

// A URL compared against link targets: entities decoded and trailing slashes
// dropped, so a homepage ending in "/" matches a link that does not.
function normalizeUrl(u) {
  return decode(u).replace(/\/+$/, "");
}

// Project names from the #projects carousel (projects/index.html; the
// homepage's #projects band is only a funnel with no slides): each slide's
// <h3> text without its badge <span>, in carousel order; slides without an
// <h3> are not projects. Every id="projects" section in the given HTML is
// read, so the concatenation of the content pages works. Kept local rather
// than imported from llms-txt.test.mjs, which would register that file's
// tests a second time — the same tradeoff workflow-run-blocks.test.mjs
// documents. An absent or unparseable #projects section yields []: main()
// fails loudly when the carousel page yields no cards.
export function cardNames(html) {
  const names = [];
  for (const m of html.matchAll(/id="projects"/g)) {
    const at = m.index;
    const start = html.lastIndexOf("<section", at);
    const end = html.indexOf("</section>", at);
    if (start < 0 || end < 0) continue;
    const section = html.slice(start, end);
    for (const li of section.matchAll(/<li class="slide" data-slide>([\s\S]*?)<\/li>/g)) {
      const h3 = li[1].match(/<h3>([\s\S]*?)<\/h3>/);
      if (!h3) continue;
      names.push(decode(h3[1].replace(/<span\b[^>]*>[\s\S]*?<\/span>/g, "")));
    }
  }
  return names;
}

// Project names from llms.txt's "## Projects" bullets: the link text with a
// trailing parenthetical alias dropped ("Spektacular (Spek)" ->
// "Spektacular"). An absent section yields [].
export function llmsProjectNames(text) {
  const m = text.match(/^## Projects\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m);
  if (!m) return [];
  return [...m[1].matchAll(/^- \[([^\]]+)\]\([^)]+\)/gm)].map((b) => decode(b[1]).replace(/\s*\([^)]*\)\s*$/, ""));
}

// Repository names linked from either surface as github.com/<org>/<repo>
// (a repo URL anywhere in the homepage or llms.txt lists that repository,
// even outside the project sections — benchmarks is linked from prose).
// Trailing sentence punctuation is dropped; repo names may contain dots.
// A link into a repository's issue tracker (the sitewide footer's Website
// problem form, #641) is a report path, not a listing, so it does not count.
export function linkedRepoNames(html, text, org = ORG) {
  const names = new Set();
  const re = new RegExp(`https://github\\.com/${org}/([A-Za-z0-9_.-]+)(?![A-Za-z0-9_.-]|/issues(?![A-Za-z0-9_.-]))`, "g");
  for (const m of `${html}\n${text}`.matchAll(re)) names.add(m[1].replace(/\.+$/, ""));
  return names;
}

// Absolute URLs the two surfaces link — index.html href values, llms.txt
// markdown targets and bare URLs — normalized for comparison. The site's own
// root is not a listing signal: a repository whose homepage is just
// hivecommons.dev (colony and quorum-companion both carry it) is not listed
// by that, only a distinct URL the site actually links counts.
export function linkTargets(html, text) {
  const urls = new Set();
  const add = (raw) => {
    const u = normalizeUrl(raw);
    if (/^https?:\/\//.test(u) && u !== SITE_ORIGIN) urls.add(u);
  };
  for (const m of html.matchAll(/href="([^"]+)"/g)) add(m[1]);
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) add(m[1]);
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) add(m[0]);
  return urls;
}

// Same-origin site paths the surfaces link: root-relative index.html hrefs
// and site-origin absolute llms.txt targets, query, fragment and trailing
// slash dropped so "/x", "/x/" and "/x?y" are one path. A repository whose
// GitHub Pages project site is served on one of these paths (software-factory
// and benchmarks are) is listed by that link.
export function sitePaths(html, text) {
  const paths = new Set();
  const add = (raw) => paths.add(raw.split(/[?#]/)[0].replace(/\/+$/, ""));
  for (const m of html.matchAll(/href="([^"]+)"/g)) {
    const href = decode(m[1]);
    if (href.startsWith("/") && !href.startsWith("//")) add(href);
  }
  for (const m of text.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)) {
    const url = decode(m[1]);
    if (url.startsWith(`${SITE_ORIGIN}/`)) add(url.slice(SITE_ORIGIN.length));
  }
  return paths;
}

// Everything the site lists a repository by, distilled from the two surfaces.
export function listingSurfaces(html, text) {
  return {
    names: new Set([...cardNames(html), ...llmsProjectNames(text)].map(normalizeName)),
    repos: linkedRepoNames(html, text),
    targets: linkTargets(html, text),
    paths: sitePaths(html, text),
  };
}

// --- drift ---------------------------------------------------------------------

// A repository ships when it is a public, non-fork, non-archived org
// repository with a release, a homepage or GitHub Pages. `repo` is the org
// listing's object (plus `hasRelease`, which the CLI probes only for
// repositories where no homepage or Pages already decides the answer).
export function isShipping(repo) {
  return !repo.fork && !repo.archived && Boolean(repo.homepage || repo.has_pages || repo.hasRelease);
}

// Why a shipping repository counts as shipping, for the tracking-issue body.
export function shippingWhy(repo) {
  if (repo.hasRelease) return "has releases";
  if (repo.has_pages) return "serves GitHub Pages";
  return "has a homepage";
}

// A repository is listed when any surface names it as a project, links its
// repository, links its homepage, or links the site path its Pages serves.
export function isListed(repo, surfaces) {
  if (surfaces.names.has(normalizeName(repo.name))) return true;
  if (surfaces.repos.has(repo.name)) return true;
  if (repo.homepage && surfaces.targets.has(normalizeUrl(repo.homepage))) return true;
  return surfaces.paths.has(`/${repo.name}`);
}

// The shipping repositories neither listed nor deliberately unlisted.
export function driftRepos({ repos, surfaces, allowlist }) {
  return repos.filter((repo) => isShipping(repo) && !isListed(repo, surfaces) && !allowlist.has(repo.name));
}

// One allowlist entry per line; blank lines and # comments (whole-line and
// trailing) are skipped.
export function parseAllowlist(text) {
  return text
    .split("\n")
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean);
}

// gh api reports a repository with no latest release as "Not Found (HTTP
// 404)"; anything else is a real API error the caller must not swallow as
// "no release".
export function isNotFoundError(stderr) {
  return /HTTP 404|Not Found/.test(stderr ?? "");
}

// --- tracking-issue bodies -------------------------------------------------------

function driftList(drift) {
  return drift
    .map((repo) => `- **${repo.name}** — ${repo.description ?? "(no description)"} (ships: ${shippingWhy(repo)}; ${repo.html_url})`)
    .join("\n");
}

const RESOLUTION = `To resolve, either list the project — add a card to the \`#projects\` carousel in \`projects/index.html\` and a bullet to the \`## Projects\` section of \`llms.txt\`, in the same order (\`scripts/llms-txt.test.mjs\` and \`scripts/jsonld-contract.test.mjs\` keep the two surfaces and the JSON-LD in step) — or, if it is deliberately unlisted, add its repository name to \`${ALLOWLIST_PATH}\` with a comment saying why.`;

export function issueBody(drift, runUrl) {
  return [
    "The scheduled project-listing drift check found shipping repositories in the hivecommons org that appear nowhere in the project cards or llms.txt:",
    "",
    driftList(drift),
    "",
    RESOLUTION,
    "",
    `Detected by the weekly \`listing-drift\` job: ${runUrl}`,
  ].join("\n");
}

export function commentBody(drift, runUrl) {
  return [
    `Still unlisted at ${runUrl}:`,
    "",
    driftList(drift),
    "",
    RESOLUTION,
  ].join("\n");
}

// --- CLI ------------------------------------------------------------------------

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
  // stderr is captured (not echoed) so the expected one-per-quiet-repository
  // "Not Found" from a release probe does not spam the log; every other
  // failure's stderr is printed before the throw, since a swallowed gh error
  // would turn an API outage into a silent wrong answer.
  const gh = (args, { quiet = false } = {}) => {
    try {
      return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      if (!quiet) {
        const stderr = String(err.stderr ?? "");
        if (stderr) process.stderr.write(stderr);
      }
      throw err;
    }
  };

  // The content pages that carry listing links: the carousel lives on
  // projects/index.html, the integration chips on integrations/index.html.
  const pages = ["index.html", "projects/index.html", "integrations/index.html"];
  const html = pages.map((p) => readFileSync(join(ROOT, p), "utf8")).join("\n");
  const cards = cardNames(readFileSync(join(ROOT, "projects/index.html"), "utf8"));
  if (!cards.length) {
    console.error("::error::projects/index.html's #projects carousel parsed to zero cards; the card surface is dead");
    process.exit(1);
  }
  const llms = readFileSync(join(ROOT, "llms.txt"), "utf8");
  const allowlist = new Set(parseAllowlist(readFileSync(join(ROOT, ALLOWLIST_PATH), "utf8")));
  const surfaces = listingSurfaces(html, llms);
  if (!surfaces.names.size || !surfaces.repos.size) {
    console.error(`::error::the listing surfaces parsed empty (${surfaces.names.size} project names, ${surfaces.repos.size} repository links): projects/index.html's #projects section or llms.txt's ## Projects no longer parses`);
    process.exit(1);
  }

  // The org's repositories, following pages until a short one.
  const repos = [];
  for (let page = 1; ; page++) {
    const batch = JSON.parse(gh(["api", `orgs/${ORG}/repos?per_page=100&page=${page}`]));
    if (!Array.isArray(batch)) throw new Error(`orgs/${ORG}/repos returned ${typeof batch}, expected an array`);
    repos.push(...batch);
    if (batch.length < 100) break;
  }

  // A release can still decide shipping only for repositories with neither a
  // homepage nor Pages; probe those, treating a 404 as "no release" and
  // anything else as the API error it is.
  for (const repo of repos) {
    if (repo.fork || repo.archived || repo.homepage || repo.has_pages) continue;
    try {
      gh(["api", `repos/${ORG}/${repo.name}/releases/latest`], { quiet: true });
      repo.hasRelease = true;
    } catch (err) {
      const stderr = String(err.stderr ?? "");
      if (!isNotFoundError(stderr)) {
        if (stderr) process.stderr.write(stderr);
        throw err;
      }
      repo.hasRelease = false;
    }
  }

  const drift = driftRepos({ repos, surfaces, allowlist });
  const shipping = repos.filter(isShipping).length;
  if (!drift.length) {
    console.log(`No listing drift: all ${shipping} shipping repositories of ${ORG} are listed on the site or deliberately unlisted.`);
  } else {
    for (const repo of drift) {
      console.log(`::warning::${repo.name} ships (${shippingWhy(repo)}) but appears nowhere in the project cards or llms.txt`);
    }
    console.log(`${drift.length} of ${shipping} shipping repositories are unlisted; the tracking issue carries the details.`);
  }

  // Only a scheduled run writes to the issue tracker: a manual dispatch
  // reports, and pull requests and pushes never run this job at all.
  if (process.env.DRIFT_EVENT !== "schedule") {
    console.log("DRIFT_EVENT is not 'schedule': reporting only, the tracking issue is untouched.");
    process.exit(0);
  }

  const runUrl = process.env.RUN_URL || `https://github.com/hivecommons/hivecommons.github.io/actions`;
  const number = gh([
    "issue", "list", "--state", "open",
    "--search", `"${ISSUE_TITLE}" in:title`,
    "--json", "number,title",
    "--jq", `[.[] | select(.title == "${ISSUE_TITLE}")][0].number // empty`,
  ]).trim();
  if (drift.length) {
    const body = number ? commentBody(drift, runUrl) : issueBody(drift, runUrl);
    if (number) gh(["issue", "comment", String(number), "--body", body]);
    else gh(["issue", "create", "--title", ISSUE_TITLE, "--body", body]);
    console.log(number ? `Commented on the tracking issue #${number}.` : "Opened the tracking issue.");
  } else if (number) {
    gh(["issue", "close", String(number), "--comment", `Recovered: every shipping repository is listed at ${new Date().toISOString()} — ${runUrl}`]);
    console.log(`Closed the tracking issue #${number}.`);
  }
}

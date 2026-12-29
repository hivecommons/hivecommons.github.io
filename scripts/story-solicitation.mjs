#!/usr/bin/env node
// Standing solicitation for the /stories/ contributor-story pipeline (#493).
// The page's publishing machinery is finished and gated — the Share-your-story
// dialog, its cross-repo issue-form contract, the card-integrity gate — but
// nothing fed it: three cards, the newest submitted months earlier, and an
// empty `contributor-story` queue in hivecommons/hive. The missing step is
// asking. This tool runs monthly from the `story-solicitation` job in
// links.yml (and on manual dispatch), recomputes the candidate pool — the
// human authors of pull requests merged across the org's repositories (the
// eight the page's own "By the numbers" section documents plus the newer org
// repos, #574), in the last LOOKBACK_DAYS days,
// minus the handles that already have a story card or sit in OWNERS — and
// opens or refreshes one tracking issue listing them, each with a merged pull request
// as public evidence, plus the production adopters named in llms.txt. The
// board is the reminder; the invitation itself stays with maintainers (see
// runbooks/story-solicitation.md). Zero dependencies; needs `gh` with a token
// that can read the org's pull requests and write this repository's issues.
// Usage: GH_REPO=owner/repo node scripts/story-solicitation.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// The name normalizer the listing surfaces already compare repository names
// with (scripts/project-drift.mjs). It is a plain script whose CLI is guarded,
// so importing it registers no tests and runs nothing — the same reuse
// deploy-freshness.mjs makes of its isNotFoundError.
import { normalizeName } from "./project-drift.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const DAY_MS = 24 * 3600 * 1000;

// The org the candidate repos live in.
export const ORG = "hivecommons";

// The repositories behind the stories page's "By the numbers" figures: its
// human-author counts and merged-PR totals name exactly these eight, and the
// queries documented in that section of stories/index.html scan the same set.
// The published figures do not move when the board's pool widens (#574); this
// list must stay in sync with the page's queries.
export const NUMBERS_REPOS = ["hive", "docs", "pluk", "hotshot", "promptargs", "rationguard", "dibs", "crux"];

// The candidate pool the board scans: the numbers repositories above plus the
// org's newer repositories (`quorum`, `quorum-companion`, `buzzsaw`, `forager`,
// `spektacular`, `homebrew-hive`, `benchmarks`, `colony` and this site
// itself), so a contributor who merged only outside the numbers pool still
// reaches the board (#574). The board's pool is a superset, never a different
// set: every numbers repo is scanned. Extending the superset further is a
// one-line change here plus a runbook note — and no longer only remembered:
// unscannedRepos below, run against the committed tree by
// scripts/story-solicitation.test.mjs, fails the PR that lists a project on
// the site without adding its repository here or to
// scripts/story-pool-allowlist.txt (#614).
export const CANDIDATE_REPOS = [...NUMBERS_REPOS, "quorum", "quorum-companion", "buzzsaw", "forager", "spektacular", "homebrew-hive", "benchmarks", "colony", "hivecommons.github.io"];

// Repositories the site lists as projects that are deliberately outside the
// board's pool, mirroring the role scripts/project-drift-allowlist.txt plays
// for the listing surfaces. One repository name per line, # comments allowed.
export const POOL_ALLOWLIST_PATH = "scripts/story-pool-allowlist.txt";

// How far back to look for merged pull requests. The job runs monthly, so
// 45 days gives deliberate overlap between runs: a contributor merged to two
// weeks before one board and again two weeks after it is on both, and a
// handle that already has a story card is dropped either way.
export const LOOKBACK_DAYS = 45;

// Safety cap on the per-repo scan. The pulls listing is paged newest-updated
// first and the scan stops as soon as a page sits entirely before the window,
// so the cap only trips if a repository's churn grows past it; the board then
// says its list may be incomplete instead of passing silently truncated.
export const MAX_PAGES = 150;

// The monthly schedule that carries the job, and the tracking issue it keeps.
// The alert jobs in links.yml use the same exact-title convention.
export const MONTHLY_CRON = "31 10 1 * *";
export const BOARD_TITLE = "stories: contributor-story solicitation board";

// The story intake the invitations point at: hivecommons/hive's issue form,
// the same template the Share-your-story dialog prefills.
export const STORY_FORM = "https://github.com/hivecommons/hive/issues/new?template=contributor-story.yml";

// GitHub handles that already have a story card, from the handle link of each
// `<p class="story-handle">` in stories/index.html (the story-cards gate pins
// that every card carries exactly one, naming its avatar's handle). `html` is
// the stories page; the return value is a Set of logins as written on the page.
export function existingHandles(html) {
  const out = new Set();
  for (const m of html.matchAll(/<p\b[^>]*class="[^"]*\bstory-handle\b[^"]*"[^>]*>([\s\S]*?)<\/p>/gi)) {
    const login = /href="https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)"/.exec(m[1])?.[1];
    if (login) out.add(login);
  }
  return out;
}

// The GitHub logins the root `OWNERS` lists as approvers or reviewers — the
// maintainers who run the solicitation. The board does not invite them: their
// contributor progression is what the maintainer-grant cards already tell
// (an OWNERS grant is itself card evidence), and the people sending the
// invitations do not need one. `owners` is the OWNERS file's text.
export function ownersHandles(owners) {
  const out = new Set();
  for (const m of owners.matchAll(/^(approvers|reviewers|emeritus_approvers|emeritus_reviewers):\s*$([\s\S]*?)(?=^\S|(?![\s\S]))/gm)) {
    for (const item of m[2].matchAll(/^\s+-\s+(\S+)\s*$/gm)) {
      if (!item[1].startsWith("#")) out.add(item[1]);
    }
  }
  return out;
}

// Whether a pulls-listing author is somebody the board can invite: a human
// account. Bot accounts (the hive's App, dependabot, github-actions) author
// most merged pull requests and are never story candidates; a null user is a
// deleted account, which cannot be invited either.
export function isBotAuthor(user) {
  if (!user?.login) return true;
  return user.type === "Bot" || user.login.endsWith("[bot]");
}

// The merged-in-window pull requests of one pulls-listing page. `items` is one
// page of `GET /repos/{org}/{repo}/pulls?state=closed&sort=updated&direction=desc`
// (newest-updated first); `since` a millisecond timestamp. Returns
// [{ repo, login, type, url, merged_at }] for the items merged at or after
// `since` — closed-unmerged and older merges drop out.
export function windowMerges(items, since, repo) {
  const out = [];
  for (const pr of items ?? []) {
    if (!pr.merged_at) continue;
    if (Date.parse(pr.merged_at) < since) continue;
    out.push({ repo, login: pr.user?.login, type: pr.user?.type, url: pr.html_url, merged_at: pr.merged_at });
  }
  return out;
}

// Whether the scan of a repository can stop after this page. The listing is
// sorted by updated_at descending and a pull request's updated_at is never
// older than its merged_at, so once a whole page sits before the window no
// later page can carry a merge inside it. An empty page is the end of the
// listing.
export function scanShouldStop(items, since) {
  if (!items || items.length === 0) return true;
  return Date.parse(items[items.length - 1].updated_at) < since;
}

// The board's candidates: `merges` is the concatenated windowMerges output
// across repositories; `existing` the excluded logins (carded handles plus
// the OWNERS maintainers). Every human login not excluded becomes one
// candidate with the repositories it merged to and one merged pull request as
// evidence (the first the
// newest-updated scan saw, i.e. its most recently updated merge). Sorted by
// login so the board is stable between otherwise equal runs.
export function candidatesFrom(merges, existing) {
  const byLogin = new Map();
  for (const m of merges) {
    if (isBotAuthor({ login: m.login, type: m.type })) continue;
    if (existing?.has(m.login)) continue;
    const seen = byLogin.get(m.login);
    if (seen) {
      seen.repos.add(m.repo);
    } else {
      byLogin.set(m.login, { login: m.login, repos: new Set([m.repo]), evidence: m.url, merged_at: m.merged_at });
    }
  }
  return [...byLogin.values()]
    .map((c) => ({ login: c.login, repos: [...c.repos].sort(), evidence: c.evidence, merged_at: c.merged_at }))
    .sort((a, b) => a.login.localeCompare(b.login));
}

// The production adopters llms.txt names, for the board's adopter half:
// "Hive runs in production at X, Y and Z; other adopters are pre-production."
// The semicolon is the anchor — adopter names themselves carry periods
// (tunaos.org), so a sentence period cannot be the terminator. Returns the
// names, or null when the sentence is not found (rephrased, moved) so the
// board falls back to pointing at llms.txt instead of silently dropping the
// section.
export function productionAdopters(llms) {
  const section = /^## Adopters\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(llms)?.[1] ?? "";
  const m = /runs in production at ([^;\n]+);/.exec(section.replace(/\s+/g, " "));
  if (!m) return null;
  return m[1].split(/,| and /).map((s) => s.trim()).filter(Boolean);
}

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// The board issue's body. `candidates` from candidatesFrom, `adopters` from
// productionAdopters (null when unreadable), `since`/`now` millisecond
// timestamps, `truncated` true when a repository's scan hit MAX_PAGES.
export function boardBody({ candidates, adopters, since, now = Date.now(), truncated, repos = CANDIDATE_REPOS, org = ORG, storyForm = STORY_FORM }) {
  const lines = [];
  lines.push(`The standing solicitation board for the [contributor stories page](https://hivecommons.dev/stories/): who to ask for a story this month. The page publishes evidenced stories only, and its queue fills when somebody asks — this board makes the asking routine rather than remembered (#493).`);
  lines.push("");
  lines.push(`Refreshed monthly by the \`story-solicitation\` job in [${org}/hivecommons.github.io](https://github.com/${org}/hivecommons.github.io) (runbook: \`runbooks/story-solicitation.md\` in that repository). The invitation itself is sent by a maintainer, not by this job.`);
  lines.push("");
  lines.push(`## Contributors to invite`);
  lines.push("");
  lines.push(`Human authors of pull requests merged in ${org}/{${repos.join(", ")}} between ${isoDay(since)} and ${isoDay(now)}, who neither have a story card on the page nor sit in the repository's OWNERS:`);
  lines.push("");
  if (candidates.length) {
    for (const c of candidates) {
      lines.push(`- [${c.login}](https://github.com/${c.login}) — merged to ${c.repos.map((r) => `\`${r}\``).join(", ")}: ${c.evidence} (merged ${isoDay(Date.parse(c.merged_at))})`);
    }
  } else {
    lines.push(`- _(nobody new this month — no human author without a story card merged a pull request in the window)_`);
  }
  lines.push("");
  lines.push(`## Adopters to invite`);
  lines.push("");
  if (adopters?.length) {
    lines.push(`Production adopters named in [llms.txt](https://hivecommons.dev/llms.txt), none of whom has an adopter story on the page yet: ${adopters.join(", ")}. An adopter story is a kind of evidence the page does not have at all today.`);
  } else {
    lines.push(`Read the production adopters named in [llms.txt](https://hivecommons.dev/llms.txt) — the board could not parse the adopters sentence, so check it by hand (and teach scripts/story-solicitation.mjs the new wording).`);
  }
  lines.push("");
  lines.push(`## How to invite`);
  lines.push("");
  lines.push(`One message, no chasing: a GitHub comment or mention on the linked pull request, a Discord message, or an email — pointing at the story form, ${storyForm}, or the Share-your-story dialog on the stories page. What makes a card, and the evidence bar, is in the runbook.`);
  lines.push("");
  lines.push(`## Maintainer checklist`);
  lines.push("");
  lines.push(`- [ ] Invite the contributors above (or tick with a reason not to)`);
  lines.push(`- [ ] Invite the production adopters`);
  lines.push(`- [ ] Refresh the "By the numbers" section of the stories page if its "as of" date is more than a month old`);
  if (truncated) {
    lines.push("");
    lines.push(`> Note: a repository's scan reached its page cap, so the candidate list above may be incomplete this month.`);
  }
  lines.push("");
  return lines.join("\n");
}

// Repositories the site lists as projects that the board's pool does not scan
// (#614): colony was listed (#607) but stayed outside the pool, so a
// contributor whose only merged work was there never reached the board and
// never got invited — the second such drift after #574, and nothing noticed,
// because the tests pinned the script's behavior, never the pool's membership.
// This is the pool-side answer to the rule #494 gave the listing surfaces:
// `names` are the project names the surfaces carry (project cards, llms.txt
// bullets) and `links` the github.com/<org>/<repo> names they link — both
// parsed by scripts/project-drift.mjs, which diffs the same surfaces against
// the org's repositories. A name counts as scanned when it matches a pool
// repository whatever casing, spacing or separators either side uses
// ("Quorum Companion" scans quorum-companion); a link when it names a pool
// repository exactly. A repository deliberately outside the pool is named in
// scripts/story-pool-allowlist.txt. Returns the offending names sorted, []
// when the pool covers every listed project.
export function unscannedRepos({ names, links, pool = CANDIDATE_REPOS, allowlist = [] }) {
  const allow = new Set(allowlist);
  const poolNames = new Set(pool.map(normalizeName));
  const allowNames = new Set([...allow].map(normalizeName));
  const gaps = new Set();
  for (const name of names ?? []) {
    if (!poolNames.has(normalizeName(name)) && !allowNames.has(normalizeName(name))) gaps.add(name);
  }
  for (const repo of links ?? []) {
    if (!pool.includes(repo) && !allow.has(repo)) gaps.add(repo);
  }
  return [...gaps].sort();
}

// The `story-solicitation` job must keep running this tool with the API access
// it needs: the #493 blind spot was a finished pipeline nothing fed, and
// nothing else notices a dropped step, cron or permission.
export function wiringProblems(yaml) {
  const job = /^\s{2}story-solicitation:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return ["links.yml has no story-solicitation job to keep the /stories/ pipeline fed (#493)"];
  const problems = [];
  if (!/run:[^\n]*scripts\/story-solicitation\.mjs/.test(job[1])) {
    problems.push("the story-solicitation job does not run scripts/story-solicitation.mjs: the board goes stale and the story queue stays drained (#493)");
  }
  if (!/issues:\s*write/.test(job[1])) {
    problems.push("the story-solicitation job grants no `issues: write` permission, so it cannot open or update the board issue");
  }
  if (!/GH_TOKEN:\s*\$\{\{ github\.token \}\}/.test(job[1])) {
    problems.push("the story-solicitation step does not pass GH_TOKEN: ${{ github.token }}, so its gh calls cannot authenticate");
  }
  if (!/GH_REPO:\s*\$\{\{ github\.repository \}\}/.test(job[1])) {
    problems.push("the story-solicitation step does not pass GH_REPO: ${{ github.repository }}, the repository whose board it updates");
  }
  if (!new RegExp(`cron:\\s*["']${MONTHLY_CRON.replace(/\*/g, "\\*")}["']`).test(yaml)) {
    problems.push(`links.yml declares no schedule for the monthly board refresh (cron "${MONTHLY_CRON}")`);
  }
  if (!job[1].includes(`github.event.schedule == '${MONTHLY_CRON}'`)) {
    problems.push(`the story-solicitation job's if: does not select the monthly schedule (${MONTHLY_CRON}), so the board never refreshes`);
  }
  return problems;
}

// Server-side projection for the pulls listing: a raw page embeds the full
// head and base repository objects (about a megabyte per 100-item page),
// which overflows a child process's stdout buffer; gh's --jq keeps only the
// fields the scan reads. A deleted author's null user projects to nulls,
// which isBotAuthor treats as uninvitable.
export const PULLS_FIELDS = "[.[] | {user: {login: .user.login, type: .user.type}, merged_at, updated_at, html_url}]";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repo = process.env.GH_REPO;
  if (!repo) {
    console.error("::error::set GH_REPO=owner/repo");
    process.exit(2);
  }
  const gh = (args, input) => execFileSync("gh", args, { encoding: "utf8", ...(input === undefined ? {} : { input }) });
  const excluded = new Set([
    ...existingHandles(readFileSync(join(ROOT, "stories", "index.html"), "utf8")),
    ...ownersHandles(readFileSync(join(ROOT, "OWNERS"), "utf8")),
  ]);
  const adopters = productionAdopters(readFileSync(join(ROOT, "llms.txt"), "utf8"));
  const since = Date.now() - LOOKBACK_DAYS * DAY_MS;
  const merges = [];
  let truncated = false;
  for (const name of CANDIDATE_REPOS) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const items = JSON.parse(gh(["api", `repos/${ORG}/${name}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`, "--jq", PULLS_FIELDS]));
      merges.push(...windowMerges(items, since, name));
      if (scanShouldStop(items, since)) break;
      if (page === MAX_PAGES) truncated = true;
    }
  }
  const candidates = candidatesFrom(merges, excluded);
  const body = boardBody({ candidates, adopters, since, now: Date.now(), truncated });
  const open = JSON.parse(gh(["issue", "list", "--state", "open", "--search", `"${BOARD_TITLE}" in:title`, "--json", "number,title"]));
  const board = open.find((i) => i.title === BOARD_TITLE);
  if (board) {
    gh(["issue", "edit", String(board.number), "--body-file", "-"], body);
  } else {
    gh(["issue", "create", "--title", BOARD_TITLE, "--body-file", "-"], body);
  }
  console.log(`story-solicitation: ${candidates.length} candidate${candidates.length === 1 ? "" : "s"} to invite; board ${board ? `refreshed on #${board.number}` : "opened"}`);
}

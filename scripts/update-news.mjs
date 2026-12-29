#!/usr/bin/env node
// Regenerates the releases list on /news/ from the org's public GitHub
// releases (#504). The site's hand-copied dated content rots (#492, #493,
// #495), so the /news/ page carries no hand-typed entries: this tool lists
// the org's public repositories, reads each one's newest release, and
// rewrites the region between the two `news-releases` markers in
// news/index.html (the markers and everything outside them stay hand-written;
// hand edits between them are overwritten by the next refresh). The same
// entries are serialized a second way, as the Atom feed at news/feed.xml
// (#619): the page is the human rendering, the feed the machine-subscribable
// one, and both are stamped with the same generation time so they cannot
// drift apart. The weekly News refresh workflow (.github/workflows/news.yml)
// runs it on a schedule and opens a pull request with the result, and
// scripts/news-releases.test.mjs gates the committed region's and the feed's
// shape and freshness, so a stalled refresh fails CI instead of silently
// serving stale data.
//
// Usage: node scripts/update-news.mjs   (GH_TOKEN is used for the API reads
// when present; without it the unauthenticated per-IP limit applies, which is
// enough for a single run but not for repeated refreshes.)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

export const ROOT = join(HERE, "..");
export const PAGE_PATH = "news/index.html";
export const FEED_PATH = "news/feed.xml";
// The two surfaces' canonical addresses: the page a browser reads, the feed a
// subscriber's reader polls. news-releases.test.mjs imports these so the gate
// and the generator cannot drift apart.
export const PAGE_URL = "https://hivecommons.dev/news/";
export const FEED_URL = "https://hivecommons.dev/news/feed.xml";
export const ORG = "hivecommons";
// One entry per repository — its newest published release (prereleases
// included; drafts are skipped, since a token with push access sees them), so
// a project that ships several releases a day does not drown out the rest of
// the org.
export const ENTRY_LIMIT = 12;
export const API_ROOT = "https://api.github.com";

// The region's exact fence posts; news-releases.test.mjs imports these so the
// gate and the generator cannot drift apart.
export const START_MARKER = "<!-- news-releases:start -->";
export const END_MARKER = "<!-- news-releases:end -->";

// Repository names and release tags this tool will render. GitHub allows far
// looser names, but anything outside this set would need URL-encoding to link
// and entity-escaping to display; a release that cannot be linked and shown
// verbatim is skipped rather than rendered wrong (releaseEntry returns null).
export const NAME_RE = /^[\w.+-]+$/;

// Org repositories that are infrastructure rather than products, whose
// "releases" are automation artifacts (the Homebrew tap auto-tags every
// formula update `contribute-<sha>`). The site deliberately lists no tap
// content anywhere else; feeding the recency surface from it would show a
// hash where a version belongs. This curates the feed's sources, not its
// entries — everything a listed source publishes still renders verbatim.
export const EXCLUDED_REPOS = new Set(["homebrew-hive"]);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// "2026-12-15T01:31:36Z" -> "December 15, 2026" (the site's date style, per
// the story cards). Input must already be validated (see releaseEntry).
export function formatDate(iso) {
  const date = new Date(iso);
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

// A release object from the API as the region renders it, or null when the
// release cannot be rendered verbatim: no html_url under the org, a tag or
// repository name outside NAME_RE, or no parseable publish date.
export function releaseEntry(release, org = ORG) {
  if (!release || typeof release !== "object") return null;
  const match = new RegExp(`^https://github\\.com/${org}/([^/]+)/releases/tag/`).exec(release.html_url ?? "");
  if (!match) return null;
  const repo = match[1];
  const tag = release.tag_name;
  if (!NAME_RE.test(repo) || typeof tag !== "string" || !NAME_RE.test(tag)) return null;
  const publishedAt = release.published_at;
  if (typeof publishedAt !== "string" || Number.isNaN(Date.parse(publishedAt))) return null;
  return {
    repo,
    tag,
    publishedAt,
    repoUrl: `https://github.com/${org}/${repo}`,
    tagUrl: `https://github.com/${org}/${repo}/releases/tag/${tag}`,
  };
}

// The newest release of every public, non-fork, non-excluded repository in the
// org, newest first, capped at ENTRY_LIMIT. Private repositories are filtered
// out because an org member's GH_TOKEN can list them. `fetchJson(path)` performs
// the API GET (injected so the self-test needs no network). A release that
// exists but cannot be rendered drops its repository from the page, so `warn`
// names it; GitHub shows the `::warning::` line on the workflow run.
export async function collectReleases({ fetchJson, org = ORG, limit = ENTRY_LIMIT, warn = console.log }) {
  const repos = [];
  for (let page = 1; ; page++) {
    const batch = await fetchJson(`/orgs/${org}/repos?type=public&per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new Error(`GET /orgs/${org}/repos returned no repository list`);
    for (const repo of batch) {
      if (repo && typeof repo === "object" && !repo.private && !repo.fork && !EXCLUDED_REPOS.has(repo.name)) repos.push(repo);
    }
    if (batch.length < 100) break;
  }
  const entries = [];
  for (const repo of repos) {
    const releases = await fetchJson(`/repos/${org}/${repo.name}/releases?per_page=100`);
    if (!Array.isArray(releases)) continue;
    const newest = releases.find((release) => !release?.draft);
    const entry = releaseEntry(newest, org);
    if (entry) entries.push(entry);
    // JSON.stringify keeps a tag with a newline from starting a workflow command.
    else if (newest) warn(`::warning::update-news: ${repo.name} left off /news/: its newest release (tag ${JSON.stringify(newest.tag_name)}) cannot be rendered`);
  }
  // ISO-8601 UTC timestamps sort chronologically as strings; the repo-name
  // tiebreak keeps the output deterministic when two repositories publish
  // in the same second (the gate allows equal adjacent timestamps).
  entries.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.repo.localeCompare(b.repo));
  return entries.slice(0, limit);
}

// The region's HTML: the ordered list plus the "generated on" note, all from
// validated entries, so the committed markup is what news-releases.test.mjs
// expects and what a browser renders is what the gate read.
export function renderRegion(entries, generatedAt) {
  const items = entries.map((entry) => [
    `      <li class="news-item">`,
    `        <a class="news-repo" href="${escapeHtml(entry.repoUrl)}">${escapeHtml(entry.repo)}</a>`,
    `        <a class="news-tag" href="${escapeHtml(entry.tagUrl)}">${escapeHtml(entry.tag)}</a>`,
    `        <time class="news-date" datetime="${escapeHtml(entry.publishedAt)}">${formatDate(entry.publishedAt)}</time>`,
    `      </li>`,
  ].join("\n"));
  const stamp = escapeHtml(generatedAt);
  // An empty list is rendered as-is: scripts/news-releases.test.mjs fails on
  // it (a recency surface with zero entries is a broken feed, not an empty
  // org), so the failure stays loud instead of being papered over here.
  return [
    `<ol class="news-list" data-news-releases data-generated-at="${stamp}">`,
    items.join("\n"),
    `</ol>`,
    `<p class="news-note">Generated on <time datetime="${stamp}">${formatDate(generatedAt)}</time> by <code>scripts/update-news.mjs</code> from the org's public GitHub releases — the newest release of each repository, newest first. The weekly News refresh workflow re-runs it; hand edits between the markers are overwritten.</p>`,
  ].join("\n");
}

// The Atom serialization of the same entries (#619): one <entry> per release,
// newest first, in the same order the page renders them. The feed-level
// <updated> is the same stamp the page's data-generated-at carries, so a
// reader polling the feed and a visitor loading the page see one generation.
// Like renderRegion, this renders only validated entries, so the committed
// bytes are what news-releases.test.mjs expects.
export function renderFeed(entries, generatedAt, { feedUrl = FEED_URL, pageUrl = PAGE_URL } = {}) {
  const stamp = escapeHtml(generatedAt);
  const items = entries.map((entry) => [
    `  <entry>`,
    `    <title>${escapeHtml(`${entry.repo} ${entry.tag}`)}</title>`,
    `    <id>${escapeHtml(entry.tagUrl)}</id>`,
    `    <link rel="alternate" href="${escapeHtml(entry.tagUrl)}"/>`,
    `    <published>${escapeHtml(entry.publishedAt)}</published>`,
    `    <updated>${escapeHtml(entry.publishedAt)}</updated>`,
    `    <summary>The newest published release of ${escapeHtml(entry.repo)}.</summary>`,
    `  </entry>`,
  ].join("\n"));
  return [
    `<?xml version="1.0" encoding="utf-8"?>`,
    `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">`,
    `  <title>Hive Commons — What's new</title>`,
    `  <subtitle>Recent releases across Hive Commons projects, newest first, generated from the org's public GitHub release feed.</subtitle>`,
    `  <id>${escapeHtml(feedUrl)}</id>`,
    `  <link rel="alternate" href="${escapeHtml(pageUrl)}"/>`,
    `  <link rel="self" href="${escapeHtml(feedUrl)}"/>`,
    `  <updated>${stamp}</updated>`,
    items.join("\n"),
    `</feed>`,
    ``,
  ].join("\n");
}

// Replaces the region between the markers, keeping the markers and everything
// outside them byte-for-byte. Throws when either marker is missing or doubled
// (a hand edit that moved them must fail the refresh, not silently relocate
// the generated region).
export function spliceRegion(html, region) {
  const count = (marker) => html.split(marker).length - 1;
  if (count(START_MARKER) !== 1) throw new Error(`expected exactly one ${START_MARKER} in ${PAGE_PATH}, found ${count(START_MARKER)}`);
  if (count(END_MARKER) !== 1) throw new Error(`expected exactly one ${END_MARKER} in ${PAGE_PATH}, found ${count(END_MARKER)}`);
  const start = html.indexOf(START_MARKER) + START_MARKER.length;
  const end = html.indexOf(END_MARKER);
  if (end < start) throw new Error(`${END_MARKER} appears before ${START_MARKER} in ${PAGE_PATH}`);
  return `${html.slice(0, start)}\n${region.trim()}\n${html.slice(end)}`;
}

// The default API reader: api.github.com with the GitHub JSON media type,
// authenticated when GH_TOKEN is set (the workflow passes github.token; a
// local run without it shares the unauthenticated per-IP limit).
export async function defaultFetchJson(path, { token = process.env.GH_TOKEN, apiRoot = API_ROOT } = {}) {
  const headers = { Accept: "application/vnd.github+json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  // Node rejects a transport failure as a bare "fetch failed"; the code is in `cause`.
  const unread = (error) => {
    throw new Error(`GET ${path} failed: ${error.cause?.code || error.message}`, { cause: error });
  };
  const response = await fetch(`${apiRoot}${path}`, { headers }).catch(unread);
  if (!response.ok) throw new Error(`GET ${path} failed with HTTP ${response.status}`);
  return response.json().catch(unread);
}

// One refresh: collect, render, splice, write — the page's region and the
// Atom feed from the same entries and the same stamp. The readers/writers and
// clock are injected so the self-test drives the whole flow offline. The feed
// is written unconditionally: it is wholly generated (no hand-written fence
// posts to preserve), and its bytes are deterministic, so an unchanged
// regeneration writes identical content and stays out of the diff.
export async function run({ fetchJson = defaultFetchJson, readFile = (p) => readFileSync(p, "utf8"), writeFile = (p, s) => writeFileSync(p, s), now = () => new Date().toISOString(), pagePath = join(ROOT, PAGE_PATH), feedPath = join(ROOT, FEED_PATH), warn } = {}) {
  const entries = await collectReleases({ fetchJson, warn });
  const stamp = now();
  const html = readFile(pagePath);
  const updated = spliceRegion(html, renderRegion(entries, stamp));
  if (updated !== html) writeFile(pagePath, updated);
  writeFile(feedPath, renderFeed(entries, stamp));
  return { entries: entries.length, changed: updated !== html };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().then(
    (result) => {
      console.log(`update-news: ${result.entries} release(s) rendered to ${PAGE_PATH} and ${FEED_PATH}${result.changed ? "" : " (no page change)"}`);
    },
    (error) => {
      console.error(`update-news: ${error.message}`);
      process.exitCode = 1;
    },
  );
}

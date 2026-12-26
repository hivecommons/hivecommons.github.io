#!/usr/bin/env node
// Self-test for scripts/update-news.mjs, the generator behind the /news/
// releases list (#504). Everything network-shaped is injected (a fake
// fetchJson, in-memory files, a fixed clock), so the parser, the ordering and
// capping, the marker splice and the CLI flow are asserted offline; the API
// itself is exercised only by the News refresh workflow. Every branch of the
// tool runs under this suite (coverage-floor.test.mjs holds it there).
// Usage: node --test scripts/update-news.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ENTRY_LIMIT,
  END_MARKER,
  ORG,
  START_MARKER,
  collectReleases,
  defaultFetchJson,
  escapeHtml,
  formatDate,
  releaseEntry,
  renderRegion,
  run,
  spliceRegion,
} from "./update-news.mjs";

const RELEASE = {
  html_url: `https://github.com/${ORG}/crux/releases/tag/v0.5.0`,
  tag_name: "v0.5.0",
  published_at: "2026-12-15T01:31:36Z",
};

test("escapeHtml escapes the four characters that break attribute values and text", () => {
  assert.equal(escapeHtml(`a&b<c>d"e`), "a&amp;b&lt;c&gt;d&quot;e");
  assert.equal(escapeHtml("plain"), "plain");
});

test("formatDate renders the site's Month D, YYYY style in UTC", () => {
  assert.equal(formatDate("2026-12-15T01:31:36Z"), "December 15, 2026");
  assert.equal(formatDate("2026-01-02T23:59:59Z"), "January 2, 2026");
});

test("releaseEntry maps a release to its rendered fields", () => {
  assert.deepEqual(releaseEntry(RELEASE), {
    repo: "crux",
    tag: "v0.5.0",
    publishedAt: "2026-12-15T01:31:36Z",
    repoUrl: `https://github.com/${ORG}/crux`,
    tagUrl: `https://github.com/${ORG}/crux/releases/tag/v0.5.0`,
  });
});

test("releaseEntry rejects what cannot be rendered verbatim, and says why it must", () => {
  // A release that cannot be linked and shown as-is would render wrong
  // markup, so it is skipped: null for every unrenderable shape.
  assert.equal(releaseEntry(null), null);
  assert.equal(releaseEntry("not an object"), null);
  assert.equal(releaseEntry({ ...RELEASE, html_url: "https://example.org/elsewhere" }), null);
  assert.equal(releaseEntry({ ...RELEASE, html_url: `https://github.com/other-org/crux/releases/tag/v0.5.0` }), null);
  assert.equal(releaseEntry({ ...RELEASE, html_url: `https://github.com/${ORG}/a b/releases/tag/v0.5.0` }), null);
  assert.equal(releaseEntry({ ...RELEASE, tag_name: "not a/tag" }), null);
  assert.equal(releaseEntry({ ...RELEASE, tag_name: 42 }), null);
  assert.equal(releaseEntry({ ...RELEASE, tag_name: undefined }), null);
  assert.equal(releaseEntry({ ...RELEASE, published_at: "not a date" }), null);
  assert.equal(releaseEntry({ ...RELEASE, published_at: undefined }), null);
});

test("collectReleases takes each repository's newest release, sorts newest first and caps the list", async () => {
  const calls = [];
  const fetchJson = async (path) => {
    calls.push(path);
    if (path.startsWith("/orgs/")) {
      // Two pages: the first carries 100 repositories (the maximum the API
      // returns), the second the remainder, so the pagination loop ends.
      const repo = (name) => ({ name, fork: false });
      const page1 = Array.from({ length: 100 }, (_, i) => repo(`repo-${i}`));
      const page2 = [repo("repo-alpha"), { name: "a-fork", fork: true }, { name: "homebrew-hive", fork: false }, repo("repo-beta")];
      return path.endsWith("page=1") ? page1 : page2;
    }
    if (path.includes("/repo-alpha/releases")) return [{ ...RELEASE, tag_name: "v1.0.0", published_at: "2026-12-01T00:00:00Z", html_url: `https://github.com/${ORG}/repo-alpha/releases/tag/v1.0.0` }];
    if (path.includes("/repo-beta/releases")) return [{ ...RELEASE, tag_name: "v2.0.0", published_at: "2026-12-20T00:00:00Z", html_url: `https://github.com/${ORG}/repo-beta/releases/tag/v2.0.0` }];
    if (path.includes("/repo-0/releases")) return [{ ...RELEASE, tag_name: "v0.0.1", published_at: "2026-12-10T00:00:00Z", html_url: `https://github.com/${ORG}/repo-0/releases/tag/v0.0.1` }];
    if (path.includes("/repo-1/releases")) return []; // a repository with no releases
    return [{ ...RELEASE, tag_name: "same/old", published_at: "2026-12-05T00:00:00Z" }]; // unrenderable tag: skipped
  };
  const entries = await collectReleases({ fetchJson, limit: 3 });
  // beta (Dec 20) before alpha (Dec 1) and repo-0 (Dec 10): newest first; the
  // fork, the excluded tap, the empty repository and the unrenderable tag
  // contribute nothing.
  assert.deepEqual(entries.map((e) => e.repo), ["repo-beta", "repo-0", "repo-alpha"]);
  // Both repository pages were read before any release was fetched, and the
  // excluded Homebrew tap's releases were never asked for.
  assert.equal(calls.filter((p) => p.startsWith("/orgs/")).length, 2);
  assert.equal(calls.some((p) => p.includes("homebrew-hive")), false);
});

test("collectReleases leaves out private repositories and looks past draft releases", async () => {
  // A member's GH_TOKEN lists private repositories, and a token with push
  // access lists drafts (published_at null) among a repository's releases.
  const calls = [];
  const fetchJson = async (path) => {
    calls.push(path);
    if (path.startsWith("/orgs/")) return [{ name: "secret", fork: false, private: true }, { name: "crux", fork: false, private: false }];
    const perPage = Number(new URL(path, "https://api.github.com").searchParams.get("per_page"));
    return [{ ...RELEASE, tag_name: "v0.6.0", draft: true, published_at: null }, RELEASE].slice(0, perPage);
  };
  const entries = await collectReleases({ fetchJson });
  assert.deepEqual(entries.map((e) => [e.repo, e.tag]), [["crux", "v0.5.0"]]);
  assert.equal(calls.some((p) => p.includes("/secret/")), false);
});

test("collectReleases names a repository it drops for an unrenderable newest release", async () => {
  const fetchJson = async (path) => {
    if (path.startsWith("/orgs/")) return [{ name: "crux", fork: false }, { name: "slashed", fork: false }, { name: "empty", fork: false }];
    if (path.includes("/crux/")) return [RELEASE];
    if (path.includes("/empty/")) return [];
    return [{ ...RELEASE, html_url: `https://github.com/${ORG}/slashed/releases/tag/chart/v1`, tag_name: "chart/v1" }];
  };
  const warnings = [];
  const entries = await collectReleases({ fetchJson, warn: (line) => warnings.push(line) });
  assert.deepEqual(entries.map((e) => e.repo), ["crux"]);
  // Only the dropped release is named: a repository with none is not a fault.
  assert.deepEqual(warnings, [`::warning::update-news: slashed left off /news/: its newest release (tag "chart/v1") cannot be rendered`]);
});

test("collectReleases orders equal timestamps by repository name", async () => {
  const fetchJson = async (path) => {
    if (path.startsWith("/orgs/")) return [{ name: "zeta", fork: false }, { name: "alpha", fork: false }];
    if (path.includes("/zeta/releases")) return [{ ...RELEASE, tag_name: "v1.0.0", html_url: `https://github.com/${ORG}/zeta/releases/tag/v1.0.0` }];
    return [{ ...RELEASE, tag_name: "v1.0.0", html_url: `https://github.com/${ORG}/alpha/releases/tag/v1.0.0` }];
  };
  assert.deepEqual((await collectReleases({ fetchJson })).map((e) => e.repo), ["alpha", "zeta"]);
});

test("collectReleases fails loudly when the repository listing is not a list", async () => {
  await assert.rejects(collectReleases({ fetchJson: async () => ({ message: "Not Found" }) }), /returned no repository list/);
});

test("collectReleases skips a repository whose release listing is not a list", async () => {
  const fetchJson = async (path) => {
    if (path.startsWith("/orgs/")) return [{ name: "odd", fork: false }];
    return { message: "Not Found" };
  };
  assert.deepEqual(await collectReleases({ fetchJson }), []);
});

test("collectReleases keeps the entry limit the page documents", () => {
  assert.equal(ENTRY_LIMIT, 12);
});

test("renderRegion emits the markup news-releases.test.mjs gates", () => {
  const region = renderRegion([releaseEntry(RELEASE)], "2026-12-22T16:00:00.000Z");
  assert.equal(
    region,
    [
      `<ol class="news-list" data-news-releases data-generated-at="2026-12-22T16:00:00.000Z">`,
      `      <li class="news-item">`,
      `        <a class="news-repo" href="https://github.com/${ORG}/crux">crux</a>`,
      `        <a class="news-tag" href="https://github.com/${ORG}/crux/releases/tag/v0.5.0">v0.5.0</a>`,
      `        <time class="news-date" datetime="2026-12-15T01:31:36Z">December 15, 2026</time>`,
      `      </li>`,
      `</ol>`,
      `<p class="news-note">Generated on <time datetime="2026-12-22T16:00:00.000Z">December 22, 2026</time> by <code>scripts/update-news.mjs</code> from the org's public GitHub releases — the newest release of each repository, newest first. The weekly News refresh workflow re-runs it; hand edits between the markers are overwritten.</p>`,
    ].join("\n"),
  );
});

test("renderRegion renders an empty feed as an empty list, not a fabricated entry", () => {
  const region = renderRegion([], "2026-12-22T16:00:00.000Z");
  assert.match(region, /^<ol class="news-list" data-news-releases data-generated-at="2026-12-22T16:00:00\.000Z">$/m);
  assert.equal(region.includes("news-item"), false);
  assert.match(region, /<p class="news-note">/);
});

test("spliceRegion replaces only the bytes between the markers", () => {
  const page = `<section>\n  ${START_MARKER}\nold region\n  ${END_MARKER}\n</section>\n`;
  const spliced = spliceRegion(page, renderRegion([releaseEntry(RELEASE)], "2026-12-22T16:00:00.000Z"));
  assert.ok(spliced.startsWith(`<section>\n  ${START_MARKER}\n`));
  assert.ok(spliced.endsWith(`\n${END_MARKER}\n</section>\n`));
  assert.ok(spliced.includes('class="news-list"'));
  assert.equal(spliced.includes("old region"), false);
});

test("spliceRegion refuses a page whose markers are missing, doubled or reversed", async () => {
  const region = renderRegion([], "2026-12-22T16:00:00.000Z");
  await assert.rejects(async () => spliceRegion(`no markers here`, region), /expected exactly one .*start.* found 0/);
  await assert.rejects(async () => spliceRegion(`${START_MARKER}${START_MARKER}${END_MARKER}`, region), /expected exactly one .*start.* found 2/);
  await assert.rejects(async () => spliceRegion(`${END_MARKER}${START_MARKER}`, region), /appears before/);
});

test("run writes the regenerated page and reports the entry count", async () => {
  const page = `page\n${START_MARKER}\nstale\n${END_MARKER}\n`;
  const written = [];
  const fetchJson = async (path) => {
    if (path.startsWith("/orgs/")) return [{ name: "crux", fork: false }];
    return [RELEASE];
  };
  const result = await run({
    fetchJson,
    readFile: () => page,
    writeFile: (p, s) => written.push([p, s]),
    now: () => "2026-12-22T16:00:00.000Z",
    pagePath: "news/index.html",
  });
  assert.deepEqual(result, { entries: 1, changed: true });
  assert.equal(written.length, 1);
  assert.equal(written[0][0], "news/index.html");
  assert.ok(written[0][1].includes('data-generated-at="2026-12-22T16:00:00.000Z"'));
});

test("run leaves the file alone when the refresh changes nothing", async () => {
  const fetchJson = async (path) => {
    if (path.startsWith("/orgs/")) return [{ name: "crux", fork: false }];
    return [RELEASE];
  };
  const clock = () => "2026-12-22T16:00:00.000Z";
  const files = new Map([["news/index.html", `page\n${START_MARKER}\nstale\n${END_MARKER}\n`]]);
  const readWrite = {
    readFile: () => files.get("news/index.html"),
    writeFile: (p, s) => files.set(p, s),
    now: clock,
    pagePath: "news/index.html",
  };
  await run({ fetchJson, ...readWrite });
  const once = files.get("news/index.html");
  const result = await run({ fetchJson, ...readWrite });
  assert.deepEqual(result, { entries: 1, changed: false });
  assert.equal(files.get("news/index.html"), once);
});

test("defaultFetchJson authenticates with GH_TOKEN when present and fails loudly on HTTP errors", async () => {
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.GH_TOKEN;
  const requests = [];
  try {
    globalThis.fetch = async (url, init) => {
      requests.push({ url, init });
      return { ok: true, status: 200, json: async () => [{ fine: true }] };
    };
    process.env.GH_TOKEN = "test-token";
    assert.deepEqual(await defaultFetchJson("/orgs/x/repos?per_page=100&page=1"), [{ fine: true }]);
    assert.equal(requests[0].url, "https://api.github.com/orgs/x/repos?per_page=100&page=1");
    assert.equal(requests[0].init.headers.Accept, "application/vnd.github+json");
    assert.equal(requests[0].init.headers.Authorization, "Bearer test-token");

    delete process.env.GH_TOKEN;
    await defaultFetchJson("/orgs/x/repos?per_page=100&page=1");
    assert.equal(requests[1].init.headers.Authorization, undefined);

    globalThis.fetch = async () => ({ ok: false, status: 403 });
    await assert.rejects(defaultFetchJson("/orgs/x/repos"), /HTTP 403/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = originalToken;
  }
});

test("releaseEntry rejects a release with no html_url", () => {
  assert.equal(releaseEntry({ tag_name: "v1.0.0", published_at: "2026-12-15T01:31:36Z" }), null);
});

test("spliceRegion refuses a page with a start marker but no end marker", () => {
  assert.throws(() => spliceRegion(`${START_MARKER}\nold`, "<ol></ol>"), /expected exactly one .*end.* found 0/);
});

test("run reads, writes and stamps through the real file system and clock by default", async () => {
  const dir = mkdtempSync(join(tmpdir(), "update-news-"));
  try {
    const pagePath = join(dir, "index.html");
    writeFileSync(pagePath, `<section>\n  ${START_MARKER}\nold\n${END_MARKER}\n</section>\n`);
    const result = await run({ fetchJson: async () => [], pagePath });
    assert.deepEqual(result, { entries: 0, changed: true });
    const written = readFileSync(pagePath, "utf8");
    assert.match(written, /data-generated-at="\d{4}-\d{2}-\d{2}T[^"]*Z"/);
    assert.equal(written.includes("\nold\n"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

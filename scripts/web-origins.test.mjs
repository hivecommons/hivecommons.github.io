#!/usr/bin/env node
// Static gate and self-test for runbooks/web-origins.md and
// scripts/web-origins.mjs (#508). The front door links visitors to several
// origins (the apex, the hosted-Hive app behind the primary CTA, the
// docs site, spektacular.dev, dibs) that grew one case at a time, with no map
// and no monitoring rule. Before this gate, the origin behind "Request a
// Hive →" had no availability or TLS check in this repository. This gate
// holds these rules:
// - every https origin on a registered domain that a committed page or
//   llms.txt links to has a row in the map, so a new origin cannot reach the
//   front door unmapped;
// - every row is well formed: a bare origin, a probe URL on that origin and a
//   known tier;
// - every front-door row pins a body marker (#647), names exactly one owning
//   repository in its Served from cell — carried into the probe's error lines
//   so the relay target is machine-derived (#692) — and every deep probe it
//   names is a URL on that origin with its own marker (#674);
// - the docs origin's row deep-probes the contributor-relay page the stories
//   page links directly (#674);
// - the availability job runs scripts/web-origins.mjs, the step that probes
//   the front-door rows;
// - the availability runbook has a triage row for a failing front-door origin
//   that requires opening an issue in the owning repository and linking it on
//   the tracking issue before triage is complete (#692);
// - a front-door row's certificate read requires the served certificate to
//   cover the hostname, so a lapsed Pages hostname's `*.github.io` fallback
//   is named as the unprovisioned shape instead of being misread as
//   remaining lifetime (#672).
// Each rule has a fixture self-test. Zero dependencies.
// Usage: node --test scripts/web-origins.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, htmlFiles } from "./html-pages.mjs";
import { createServer } from "node:http";
import { MAP_PATH, SLOW_SECONDS, isRegisteredHost, linkedOrigins, mapProblems, originCertProblems, originLabel, parseDeepProbes, parseMap, parseServedBy, probe, probeProblems, wiringProblems } from "./web-origins.mjs";

const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const RUNBOOK = join(ROOT, "runbooks", "availability-failure.md");
const NOW = new Date("2026-12-30T12:00:00Z");

// The runbook's triage table must cover a failing front-door origin, and its
// triage row must make the relay to the owning repository verifiable (#692):
// the triager opens an issue there and links it on the tracking issue before
// triage is complete, because the tracking issue auto-closes on the first
// green probe and would otherwise leave no trace the owner was told.
export function runbookProblems(markdown) {
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  const frontDoor = rows.find((l) => /front-door/i.test(l) && /web-origins\.md/.test(l));
  if (!frontDoor) {
    return ["runbooks/availability-failure.md has no triage row for a failing front-door origin pointing at runbooks/web-origins.md"];
  }
  if (!/owning repositor/.test(frontDoor) || !/link it in a comment on (this|the) tracking issue/.test(frontDoor)) {
    return ["runbooks/availability-failure.md's front-door triage row does not require opening an issue in the owning repository and linking it in a comment on the tracking issue before triage is complete (#692)"];
  }
  return [];
}

export function unmappedProblems(sources, rows) {
  const mapped = new Set(rows.map((r) => r.origin));
  const problems = [];
  for (const [name, text] of sources) {
    for (const origin of linkedOrigins(text)) {
      if (!mapped.has(origin)) problems.push(`${name} links to ${origin}, which has no row in runbooks/web-origins.md (add one with its probe URL and tier)`);
    }
  }
  return problems;
}

const MAP_OK = [
  "| Origin | Probe URL | Served from | Named by | Tier |",
  "|--------|-----------|-------------|----------|------|",
  "| `https://hivecommons.dev` | `https://hivecommons.dev/` | this repo | every page | apex |",
  "| `https://hive.hivecommons.dev` | `https://hive.hivecommons.dev/get-started` | the hosted Hive service (`hivecommons/hive`) | the CTA | front-door |",
].join("\n");

// --- the committed tree --------------------------------------------------------

test("the committed origin map probes the primary CTA and pins every front-door body marker", () => {
  const rows = parseMap(readFileSync(MAP_PATH, "utf8"));
  assert.deepEqual(mapProblems(rows), []);
  const hive = rows.find((r) => r.origin === "https://hive.hivecommons.dev");
  assert.equal(hive?.tier, "front-door", "the hosted-Hive origin behind \"Request a Hive →\" must be front-door tier");
  for (const row of rows.filter((r) => r.tier === "front-door")) {
    assert.ok(row.marker?.trim(), `${row.probe} needs an expected body marker in runbooks/web-origins.md (#647)`);
    for (const deep of row.deepProbes ?? []) {
      assert.ok(deep.marker?.trim(), `${deep.probe} is a deep probe on a front-door row and needs its own expected body marker in runbooks/web-origins.md (#647, #674)`);
    }
  }
});

test("the committed origin map names the owning repository of every front-door origin", () => {
  // #692: a front-door failure's relay target is machine-derived from the
  // row's Served from cell, so the docs origin's live incident names exactly
  // hivecommons/docs, the repository whose tracker the issue belongs in.
  const rows = parseMap(readFileSync(MAP_PATH, "utf8"));
  assert.deepEqual(mapProblems(rows), []);
  assert.equal(rows.find((r) => r.origin === "https://docs.hivecommons.dev")?.owners?.[0], "hivecommons/docs");
  for (const row of rows.filter((r) => r.tier === "front-door")) {
    assert.equal(row.owners?.length, 1, `${row.origin} must name exactly one owning repository in its Served from cell (#692)`);
  }
});

test("the docs origin's row deep-probes the contributor-relay page the stories page links", () => {
  // #674: the docs origin's probe URL (its root) redirects and answers in
  // under a second, while the contributor-relay page stories/index.html links
  // three times answered 200 in ~14 s with every scheduled check green. The
  // row must name it as a deep probe so the front-door tier's 10-second rule
  // reaches it.
  const rows = parseMap(readFileSync(MAP_PATH, "utf8"));
  const docs = rows.find((r) => r.origin === "https://docs.hivecommons.dev");
  const relay = docs?.deepProbes?.find((d) => d.probe === "https://docs.hivecommons.dev/docs/hive/contributor-relay");
  assert.ok(relay, "runbooks/web-origins.md must deep-probe https://docs.hivecommons.dev/docs/hive/contributor-relay on the docs origin's row (#674)");
  assert.ok(relay.marker?.trim(), "the contributor-relay deep probe needs an expected body marker (#647)");
  assert.match(readFileSync(join(ROOT, "stories", "index.html"), "utf8"), /docs\.hivecommons\.dev\/docs\/hive\/contributor-relay/, "the stories page no longer links the contributor-relay page: re-check whether the deep probe still names a page the front door sends visitors to");
});

test("every registered-domain origin a committed page or llms.txt links to is in the map", () => {
  const rows = parseMap(readFileSync(MAP_PATH, "utf8"));
  const sources = htmlFiles().map((f) => [f.slice(ROOT.length + 1), readFileSync(f, "utf8")]);
  sources.push(["llms.txt", readFileSync(join(ROOT, "llms.txt"), "utf8")]);
  assert.deepEqual(unmappedProblems(sources, rows), []);
});

test("the availability job runs scripts/web-origins.mjs", () => {
  assert.deepEqual(wiringProblems(readFileSync(WORKFLOW, "utf8")), []);
});

test("the availability runbook covers a failing front-door origin", () => {
  assert.deepEqual(runbookProblems(readFileSync(RUNBOOK, "utf8")), []);
});

// --- fixtures ------------------------------------------------------------------

test("fixture: parseMap reads origin rows and skips the header and separator", () => {
  assert.deepEqual(parseMap(MAP_OK), [
    { origin: "https://hivecommons.dev", probe: "https://hivecommons.dev/", tier: "apex" },
    { origin: "https://hive.hivecommons.dev", probe: "https://hive.hivecommons.dev/get-started", tier: "front-door", owners: ["hivecommons/hive"] },
  ]);
  assert.deepEqual(mapProblems(parseMap(MAP_OK)), []);
  assert.deepEqual(parseMap("| `https://docs.hivecommons.dev` | the docs root | front-door |"), [
    { origin: "https://docs.hivecommons.dev", probe: "", tier: "front-door" },
  ]);
  assert.deepEqual(parseMap("| `https://docs.hivecommons.dev` |"), [], "a row too short to carry a probe URL and a tier is not an origin row");
});

test("fixture: mapProblems flags an empty map, a bad tier, a foreign probe URL, a path origin, a duplicate and an unregistered domain", () => {
  assert.deepEqual(mapProblems([]), ["runbooks/web-origins.md has no origin rows"]);
  const ok = { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/", tier: "front-door", owners: ["hivecommons/docs"] };
  assert.match(mapProblems([{ ...ok, tier: "best-effort" }])[0], /tier "best-effort"/);
  assert.match(mapProblems([{ ...ok, probe: "https://hivecommons.dev/docs/" }])[0], /not a URL on that origin/);
  assert.match(mapProblems([{ ...ok, probe: "" }])[0], /not a URL on that origin/);
  assert.match(mapProblems([{ ...ok, origin: "https://docs.hivecommons.dev/docs" }])[0], /not a bare origin/);
  assert.match(mapProblems([ok, ok])[0], /more than one row/);
  assert.match(mapProblems([{ ...ok, origin: "https://exa mple.dev" }])[0], /is not a URL/);
  assert.match(mapProblems([{ origin: "https://example.com", probe: "https://example.com/", tier: "front-door" }])[0], /not on a registered domain/);
});

test("fixture: mapProblems requires exactly one owning repository on a front-door row and none on the apex row", () => {
  // #692: the relay target is machine-derived from the row's Served from
  // cell, so a front-door row that names no owner — or two — cannot carry it
  // into the error lines.
  const ok = { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/", tier: "front-door" };
  assert.match(mapProblems([ok])[0], /names no owning repository/);
  assert.match(mapProblems([{ ...ok, owners: ["hivecommons/docs", "hivecommons/hive"] }])[0], /names more than one owning repository \(hivecommons\/docs, hivecommons\/hive\)/);
  assert.deepEqual(mapProblems([{ ...ok, owners: ["hivecommons/docs"] }]), []);
  // The apex row is served by this repository and needs no owner.
  assert.deepEqual(mapProblems([{ origin: "https://hivecommons.dev", probe: "https://hivecommons.dev/", tier: "apex" }]), []);
});

test("fixture: isRegisteredHost accepts the domains and their subdomains only", () => {
  assert.ok(isRegisteredHost("hivecommons.dev"));
  assert.ok(isRegisteredHost("dibs.hivecommons.dev"));
  assert.ok(isRegisteredHost("spektacular.dev"));
  assert.ok(!isRegisteredHost("nothivecommons.dev"));
  assert.ok(!isRegisteredHost("hivecommons.github.io"));
});

test("fixture: an unmapped origin linked from a page or llms.txt fails; a mapped one or a foreign one passes", () => {
  const rows = parseMap(MAP_OK);
  assert.deepEqual(unmappedProblems([["index.html", '<a href="https://hive.hivecommons.dev/get-started">x</a> <a href="https://github.com/hivecommons">y</a>']], rows), []);
  assert.deepEqual(unmappedProblems([["llms.txt", "- [new](https://new.hivecommons.dev/start)"]], rows), [
    "llms.txt links to https://new.hivecommons.dev, which has no row in runbooks/web-origins.md (add one with its probe URL and tier)",
  ]);
  assert.equal(unmappedProblems([["index.html", "https://spektacular.dev/"]], rows).length, 1);
  assert.deepEqual(linkedOrigins("Request one at https://HIVE.hivecommons.dev."), ["https://hive.hivecommons.dev"], "case and a sentence's full stop are normalized");
});

test("fixture: probe reports a 200, a 404 without retrying, a 503 after its retries and a refused connection", async () => {
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    const status = req.url === "/ok" ? 200 : req.url === "/missing" ? 404 : 503;
    res.writeHead(status, { "content-type": "text/plain" });
    res.end("x");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const ok = await probe(`${base}/ok`, { retryDelayMs: 1 });
    assert.equal(ok.status, 200);
    assert.equal(ok.retried, false);
    hits = 0;
    const missing = await probe(`${base}/missing`, { retryDelayMs: 1 });
    assert.deepEqual([missing.status, missing.retried, hits], [404, false, 1]);
    hits = 0;
    const down = await probe(`${base}/down`, { retryDelayMs: 1 });
    assert.deepEqual([down.status, down.retried, hits], [503, true, 3]);
  } finally {
    await new Promise((r) => server.close(r));
  }
  const refused = await probe(`${base}/ok`, { retryDelayMs: 1 });
  assert.equal(refused.status, 0);
  assert.ok(refused.error, "a transport failure carries its error");
  const unsupported = await probe("ftp://127.0.0.1/", { retryDelayMs: 1 });
  assert.deepEqual([unsupported.status, unsupported.error], [0, "fetch failed"], "an error without a cause code reports its message");
});

test("fixture: probeProblems passes a timely 200 and fails a non-200, a transport failure and a slow 200", () => {
  const row = { origin: "https://hive.hivecommons.dev", probe: "https://hive.hivecommons.dev/get-started" };
  assert.deepEqual(probeProblems({ ...row, status: 200, seconds: 0.2 }), []);
  assert.match(probeProblems({ ...row, status: 503, seconds: 0.2 })[0], /returned HTTP 503/);
  assert.match(probeProblems({ ...row, status: 0, seconds: 30, error: "ETIMEDOUT" })[0], /HTTP 000 \(ETIMEDOUT\)/);
  assert.match(probeProblems({ ...row, status: 200, seconds: SLOW_SECONDS + 1 })[0], /slow-origin threshold/);
});

test("fixture: originCertProblems names a certificate that does not cover the host instead of reading its expiry", () => {
  const at = (days) => new Date(NOW.getTime() + days * 86400000).toUTCString();
  const githubio = { subject: { CN: "*.github.io" }, subjectaltname: "DNS:*.github.io", valid_to: "Mar 10 00:00:00 2027 GMT" };
  const docsCert = (validTo) => ({ subject: { CN: "docs.hivecommons.dev" }, subjectaltname: "DNS:docs.hivecommons.dev", valid_to: validTo });
  const row = { origin: "https://docs.hivecommons.dev", host: "docs.hivecommons.dev" };
  // The #566 shape on a front-door row: a Pages-served hostname whose
  // certificate has lapsed is answered with the `*.github.io` fallback, whose
  // expiry is not that hostname's to report — the verdict names the
  // unprovisioned shape and its recovery action, the way the apex read does.
  assert.deepEqual(originCertProblems({ ...row, cert: githubio, now: NOW }),
    ["front-door origin https://docs.hivecommons.dev: docs.hivecommons.dev is served a certificate that does not cover it (subject CN=*.github.io): the hostname's Pages certificate is not provisioned or has lapsed — re-save the custom domain (Settings → Pages) to re-trigger certificate provisioning, per runbooks/availability-failure.md"]);
  // A certificate with no subject at all is still reported, naming the
  // missing CN as "none" rather than throwing.
  assert.match(originCertProblems({ ...row, cert: { valid_to: githubio.valid_to }, now: NOW })[0], /subject CN=none/);
  // A covering certificate gets the shared threshold's verdicts.
  assert.deepEqual(originCertProblems({ ...row, cert: docsCert(at(30)), now: NOW }), []);
  assert.match(originCertProblems({ ...row, cert: docsCert(at(9)), now: NOW })[0], /expires in 9 day\(s\).*below the 14-day minimum/);
  assert.match(originCertProblems({ ...row, cert: docsCert(at(-2)), now: NOW })[0], /expired 2 day\(s\) ago/);
  assert.match(originCertProblems({ ...row, cert: null, now: NOW })[0], /served no certificate the check could read the expiry of/);
});

test("fixture: wiringProblems requires the availability job to run the tool", () => {
  const wired = "jobs:\n  availability:\n    steps:\n      - run: node scripts/web-origins.mjs\n  test:\n    steps: []\n";
  assert.deepEqual(wiringProblems(wired), []);
  assert.equal(wiringProblems("jobs:\n  availability:\n    steps: []\n  test:\n    steps:\n      - run: node scripts/web-origins.mjs\n").length, 1);
  assert.match(wiringProblems("jobs:\n  test: {}\n")[0], /no availability job/);
});

test("fixture: runbookProblems requires a front-door triage row with the owning-repository relay", () => {
  const relay = "| A front-door origin fails | x | open an issue in the owning repository the error names and link it in a comment on this tracking issue, per [the map](web-origins.md) |";
  assert.deepEqual(runbookProblems(`| Symptom | Cause | Action |\n|---|---|---|\n${relay}\n`), []);
  assert.deepEqual(runbookProblems("| Symptom | Cause | Action |\n|---|---|---|\n| front-door fails | x | y |\n"),
    ["runbooks/availability-failure.md has no triage row for a failing front-door origin pointing at runbooks/web-origins.md"]);
  // A row that points at the map but never requires the relay (#692's finding:
  // the manual step nothing verified).
  assert.deepEqual(runbookProblems("| Symptom | Cause | Action |\n|---|---|---|\n| A front-door origin fails | x | see [map](web-origins.md) |\n"),
    ["runbooks/availability-failure.md's front-door triage row does not require opening an issue in the owning repository and linking it in a comment on the tracking issue before triage is complete (#692)"]);
});

test("fixture: parseMap reads an optional Expected marker column and treats a dash as none", () => {
  const map = [
    "| Origin | Probe URL | Served from | Named by | Expected marker | Tier |",
    "|--------|-----------|-------------|----------|-----------------|------|",
    "| `https://docs.hivecommons.dev` | `https://docs.hivecommons.dev/` | `hivecommons/docs` | nav | `<title>Docs</title>` | front-door |",
    "| `https://dibs.hivecommons.dev` | `https://dibs.hivecommons.dev/` | `hivecommons/dibs` | llms | - | front-door |",
  ].join("\n");
  assert.deepEqual(parseMap(map), [
    { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/", tier: "front-door", marker: "<title>Docs</title>", owners: ["hivecommons/docs"] },
    { origin: "https://dibs.hivecommons.dev", probe: "https://dibs.hivecommons.dev/", tier: "front-door", owners: ["hivecommons/dibs"] },
  ]);
  assert.deepEqual(mapProblems(parseMap(map)), []);
});

test("fixture: parseMap treats a row too short to reach the Expected marker column as having no marker", () => {
  const map = [
    "| Origin | Probe URL | Served from | Named by | Expected marker | Tier |",
    "|--------|-----------|-------------|----------|-----------------|------|",
    "| `https://docs.hivecommons.dev` | `https://docs.hivecommons.dev/` | front-door |",
  ].join("\n");
  assert.deepEqual(parseMap(map), [
    { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/", tier: "front-door" },
  ]);
});

test("fixture: probeProblems fails a 200 whose body lacks the row's marker and passes one that has it", () => {
  const row = { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/", status: 200, seconds: 0.2, marker: "<title>Docs</title>" };
  assert.deepEqual(probeProblems({ ...row, body: "<html><title>Docs</title></html>" }), []);
  assert.match(probeProblems({ ...row, body: "<html>This domain is parked</html>" })[0], /lacks the expected marker/);
  assert.deepEqual(probeProblems({ ...row, marker: undefined, body: "anything" }), [], "a row without a marker is not body-checked");
});

test("fixture: parseDeepProbes reads backticked URLs with an optional -> marker and skips a dash", () => {
  assert.deepEqual(parseDeepProbes("`https://docs.hivecommons.dev/docs/hive/contributor-relay` -> `<h1>ClankeR contributor relay</h1>`"), [
    { probe: "https://docs.hivecommons.dev/docs/hive/contributor-relay", marker: "<h1>ClankeR contributor relay</h1>" },
  ]);
  assert.deepEqual(parseDeepProbes("`https://docs.hivecommons.dev/a` `https://docs.hivecommons.dev/b` -> `x`"), [
    { probe: "https://docs.hivecommons.dev/a" },
    { probe: "https://docs.hivecommons.dev/b", marker: "x" },
  ]);
  assert.deepEqual(parseDeepProbes("-"), []);
  assert.deepEqual(parseDeepProbes(""), []);
});

test("fixture: parseServedBy reads backticked owner/repo slugs and skips prose and other backticks", () => {
  assert.deepEqual(parseServedBy("the hosted Hive service (`hivecommons/hive`)"), ["hivecommons/hive"]);
  assert.deepEqual(parseServedBy("`hivecommons/docs`"), ["hivecommons/docs"]);
  assert.deepEqual(parseServedBy("this repository (GitHub Pages)"), [], "the apex row's cell names no other repository");
  assert.deepEqual(parseServedBy("the `/docs` and `/doc` shortcuts"), [], "a leading slash is not an owner/repo slug");
  assert.deepEqual(parseServedBy("the dibs entry in `llms.txt`"), [], "a backticked token without a slash is not a repository");
  assert.deepEqual(parseServedBy("`a/b` and `c/d`"), ["a/b", "c/d"]);
  assert.deepEqual(parseServedBy("-"), []);
  assert.deepEqual(parseServedBy(""), []);
});

test("fixture: probeProblems and originCertProblems carry the owning repository into every error line", () => {
  // #692: the error line is the machine-derived relay target — it must name
  // the repository that serves the origin, the way the live incident's
  // triage had to reconstruct by hand.
  const row = { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/docs/hive/contributor-relay", owner: "hivecommons/docs" };
  assert.match(probeProblems({ ...row, status: 200, seconds: 15.2 })[0], /^front-door origin https:\/\/docs\.hivecommons\.dev \(served by hivecommons\/docs\): .*slow-origin threshold/);
  assert.match(probeProblems({ ...row, status: 0, seconds: 30, error: "ETIMEDOUT" })[0], /\(served by hivecommons\/docs\): .*HTTP 000/);
  assert.match(probeProblems({ ...row, status: 200, seconds: 0.9, body: "x", marker: "<h1>y</h1>" })[0], /\(served by hivecommons\/docs\): .*lacks the expected marker/);
  assert.deepEqual(probeProblems({ ...row, status: 200, seconds: 0.9, body: "ok" }), []);
  const githubio = { subject: { CN: "*.github.io" }, subjectaltname: "DNS:*.github.io", valid_to: "Mar 10 00:00:00 2027 GMT" };
  assert.match(originCertProblems({ origin: row.origin, host: "docs.hivecommons.dev", cert: githubio, now: NOW, owner: row.owner })[0], /^front-door origin https:\/\/docs\.hivecommons\.dev \(served by hivecommons\/docs\): /);
  // Without an owner the prefix keeps its pre-#692 shape.
  assert.equal(originLabel("https://docs.hivecommons.dev"), "front-door origin https://docs.hivecommons.dev");
  assert.equal(originLabel("https://docs.hivecommons.dev", "hivecommons/docs"), "front-door origin https://docs.hivecommons.dev (served by hivecommons/docs)");
  assert.match(probeProblems({ origin: row.origin, probe: row.probe, status: 200, seconds: 15.2 })[0], /^front-door origin https:\/\/docs\.hivecommons\.dev: /);
});

test("fixture: parseMap reads an optional Deep probes column and treats a dash or a short row as none", () => {
  const withColumn = [
    "| Origin | Probe URL | Served from | Named by | Expected marker | Deep probes | Tier |",
    "|--------|-----------|-------------|----------|-----------------|--------------|------|",
    "| `https://docs.hivecommons.dev` | `https://docs.hivecommons.dev/` | `hivecommons/docs` | nav | `<h1>What is Hive Commons?</h1>` | `https://docs.hivecommons.dev/docs/hive/contributor-relay` -> `<h1>ClankeR contributor relay</h1>` | front-door |",
    "| `https://dibs.hivecommons.dev` | `https://dibs.hivecommons.dev/` | `hivecommons/dibs` | llms | `<title>DIBS</title>` | - | front-door |",
  ].join("\n");
  assert.deepEqual(parseMap(withColumn), [
    { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/", tier: "front-door", marker: "<h1>What is Hive Commons?</h1>", owners: ["hivecommons/docs"], deepProbes: [{ probe: "https://docs.hivecommons.dev/docs/hive/contributor-relay", marker: "<h1>ClankeR contributor relay</h1>" }] },
    { origin: "https://dibs.hivecommons.dev", probe: "https://dibs.hivecommons.dev/", tier: "front-door", marker: "<title>DIBS</title>", owners: ["hivecommons/dibs"] },
  ]);
  assert.deepEqual(mapProblems(parseMap(withColumn)), []);
  // A row too short to reach the Deep probes column carries no deep probes.
  assert.deepEqual(parseMap("| Origin | Probe URL | Served from | Named by | Expected marker | Deep probes | Tier |\n|---|---|---|---|---|---|---|\n| `https://dibs.hivecommons.dev` | `https://dibs.hivecommons.dev/` | dibs | llms | front-door |"), [
    { origin: "https://dibs.hivecommons.dev", probe: "https://dibs.hivecommons.dev/", tier: "front-door" },
  ]);
  // A row too short to reach the Served from column names no owner (#692).
  assert.deepEqual(parseMap("| Origin | Probe URL | Named by | Served from | Tier |\n|---|---|---|---|---|\n| `https://dibs.hivecommons.dev` | `https://dibs.hivecommons.dev/` | llms |"), [
    { origin: "https://dibs.hivecommons.dev", probe: "https://dibs.hivecommons.dev/", tier: "llms" },
  ]);
});

test("fixture: mapProblems flags a deep probe on a foreign origin and a deep probe named twice", () => {
  // #692: a front-door row must name exactly one owning repository, so the
  // fixture carries one — otherwise that rule's problem is reported first
  // and shadows the deep-probe problems this test asserts on.
  const ok = { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/", tier: "front-door", owners: ["hivecommons/docs"] };
  assert.match(mapProblems([{ ...ok, deepProbes: [{ probe: "https://hive.hivecommons.dev/get-started" }] }])[0], /deep probe .* is not a URL on that origin/);
  assert.match(mapProblems([{ ...ok, deepProbes: [{ probe: "not a url" }] }])[0], /deep probe "not a url" is not a URL on that origin/);
  assert.match(mapProblems([{ ...ok, probe: "https://docs.hivecommons.dev/docs", deepProbes: [{ probe: "https://docs.hivecommons.dev/docs" }] }])[0], /names .* as a probe more than once/);
  assert.match(mapProblems([{ ...ok, deepProbes: [{ probe: "https://docs.hivecommons.dev/a" }, { probe: "https://docs.hivecommons.dev/a" }] }])[0], /names .* as a probe more than once/);
  assert.deepEqual(mapProblems([{ ...ok, deepProbes: [{ probe: "https://docs.hivecommons.dev/docs/hive/contributor-relay", marker: "x" }] }]), []);
});

test("fixture: probeProblems applies the status, latency and marker rule to a deep probe's own URL", () => {
  // #674: a deep probe is checked like the row's probe URL — a 200 that
  // arrives slow, or without the deep probe's marker, fails.
  const deep = { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/docs/hive/contributor-relay", marker: "<h1>ClankeR contributor relay</h1>" };
  assert.deepEqual(probeProblems({ ...deep, status: 200, seconds: 0.9, body: "<h1>ClankeR contributor relay</h1>" }), []);
  assert.match(probeProblems({ ...deep, status: 200, seconds: 14.1, body: "<h1>ClankeR contributor relay</h1>" })[0], /answered 200 in 14\.1s, over the 10-second slow-origin threshold/);
  assert.match(probeProblems({ ...deep, status: 200, seconds: 0.9, body: "<html>a parked page</html>" })[0], /lacks the expected marker/);
  assert.match(probeProblems({ ...deep, status: 0, seconds: 30, error: "ETIMEDOUT" })[0], /HTTP 000 \(ETIMEDOUT\)/);
});

test("fixture: probe keeps the served body so a marker can be checked", async () => {
  const server = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Docs</title>"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const result = await probe(`http://127.0.0.1:${server.address().port}/`, { retryDelayMs: 1 });
    assert.equal(result.body, "<title>Docs</title>");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

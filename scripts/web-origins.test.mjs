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
// - every front-door row pins a body marker (#647);
// - the availability job runs scripts/web-origins.mjs, the step that probes
//   the front-door rows;
// - the availability runbook has a triage row for a failing front-door origin;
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
import { MAP_PATH, SLOW_SECONDS, isRegisteredHost, linkedOrigins, mapProblems, originCertProblems, parseMap, probe, probeProblems, wiringProblems } from "./web-origins.mjs";

const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const RUNBOOK = join(ROOT, "runbooks", "availability-failure.md");
const NOW = new Date("2026-12-30T12:00:00Z");

// The runbook's triage table must cover a failing front-door origin.
export function runbookProblems(markdown) {
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /front-door/i.test(l) && /web-origins\.md/.test(l))) {
    return ["runbooks/availability-failure.md has no triage row for a failing front-door origin pointing at runbooks/web-origins.md"];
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
  "| `https://hive.hivecommons.dev` | `https://hive.hivecommons.dev/get-started` | hive | the CTA | front-door |",
].join("\n");

// --- the committed tree --------------------------------------------------------

test("the committed origin map probes the primary CTA and pins every front-door body marker", () => {
  const rows = parseMap(readFileSync(MAP_PATH, "utf8"));
  assert.deepEqual(mapProblems(rows), []);
  const hive = rows.find((r) => r.origin === "https://hive.hivecommons.dev");
  assert.equal(hive?.tier, "front-door", "the hosted-Hive origin behind \"Request a Hive →\" must be front-door tier");
  for (const row of rows.filter((r) => r.tier === "front-door")) {
    assert.ok(row.marker?.trim(), `${row.probe} needs an expected body marker in runbooks/web-origins.md (#647)`);
  }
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
    { origin: "https://hive.hivecommons.dev", probe: "https://hive.hivecommons.dev/get-started", tier: "front-door" },
  ]);
  assert.deepEqual(mapProblems(parseMap(MAP_OK)), []);
  assert.deepEqual(parseMap("| `https://docs.hivecommons.dev` | the docs root | front-door |"), [
    { origin: "https://docs.hivecommons.dev", probe: "", tier: "front-door" },
  ]);
  assert.deepEqual(parseMap("| `https://docs.hivecommons.dev` |"), [], "a row too short to carry a probe URL and a tier is not an origin row");
});

test("fixture: mapProblems flags an empty map, a bad tier, a foreign probe URL, a path origin, a duplicate and an unregistered domain", () => {
  assert.deepEqual(mapProblems([]), ["runbooks/web-origins.md has no origin rows"]);
  const ok = { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/", tier: "front-door" };
  assert.match(mapProblems([{ ...ok, tier: "best-effort" }])[0], /tier "best-effort"/);
  assert.match(mapProblems([{ ...ok, probe: "https://hivecommons.dev/docs/" }])[0], /not a URL on that origin/);
  assert.match(mapProblems([{ ...ok, probe: "" }])[0], /not a URL on that origin/);
  assert.match(mapProblems([{ ...ok, origin: "https://docs.hivecommons.dev/docs" }])[0], /not a bare origin/);
  assert.match(mapProblems([ok, ok])[0], /more than one row/);
  assert.match(mapProblems([{ ...ok, origin: "https://exa mple.dev" }])[0], /is not a URL/);
  assert.match(mapProblems([{ origin: "https://example.com", probe: "https://example.com/", tier: "front-door" }])[0], /not on a registered domain/);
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

test("fixture: runbookProblems requires a front-door triage row pointing at the map", () => {
  assert.deepEqual(runbookProblems("| Symptom | Cause | Action |\n|---|---|---|\n| A front-door origin fails | x | see [map](web-origins.md) |\n"), []);
  assert.equal(runbookProblems("| Symptom | Cause | Action |\n|---|---|---|\n| front-door fails | x | y |\n").length, 1);
});

test("fixture: parseMap reads an optional Expected marker column and treats a dash as none", () => {
  const map = [
    "| Origin | Probe URL | Served from | Named by | Expected marker | Tier |",
    "|--------|-----------|-------------|----------|-----------------|------|",
    "| `https://docs.hivecommons.dev` | `https://docs.hivecommons.dev/` | docs | nav | `<title>Docs</title>` | front-door |",
    "| `https://dibs.hivecommons.dev` | `https://dibs.hivecommons.dev/` | dibs | llms | - | front-door |",
  ].join("\n");
  assert.deepEqual(parseMap(map), [
    { origin: "https://docs.hivecommons.dev", probe: "https://docs.hivecommons.dev/", tier: "front-door", marker: "<title>Docs</title>" },
    { origin: "https://dibs.hivecommons.dev", probe: "https://dibs.hivecommons.dev/", tier: "front-door" },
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

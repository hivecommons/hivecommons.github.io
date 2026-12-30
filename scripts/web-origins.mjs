#!/usr/bin/env node
// Front-door origin probe (#508). The scheduled `availability` job in
// links.yml watches the apex origin closely: pages, bodies, assets, the
// insecure-origin redirect, certificate expiry and deploy freshness. The
// other origins the front door sends visitors to were watched only as
// external URLs in the weekly link check (the docs site's shortcut
// destination excepted, #487). That includes the hosted-Hive app
// behind the homepage's primary "Request a Hive →" CTA, so an outage or a
// lapsed certificate on the main conversion path would show up a week late
// at best. runbooks/web-origins.md maps every committed origin to a tier.
// For each `front-door` row this tool fetches the probe URL and requires HTTP
// 200 within SLOW_SECONDS, then reads the origin's TLS certificate and
// requires what the apex read in scripts/cert-expiry.mjs requires: the
// certificate must cover the hostname (the Pages edge answers a hostname
// whose certificate has lapsed with the `*.github.io` fallback, #566) and
// carry the same minimum validity. A failure flows into the
// availability-alert tracking issue like any probe failure. A row may also
// pin an expected marker (the served page's
// <title> or a short sentinel string): the probe then keeps the response body
// and requires the marker in it, so a parked domain, placeholder page or stale
// deploy that answers 200 is caught (#623). A row without a marker keeps the
// status, latency and certificate checks only. A row may also name deep
// probes — further pages on the same origin that a front-door page links to
// directly; each gets the same status, SLOW_SECONDS and marker rule applied
// to its own URL (#674: an origin whose root answers fast can still serve a
// linked page degenerately slow, and no other scheduled check measures it).
// A front-door row also names the repository that serves its origin (the
// map's "Served from" column): this repository cannot fix those origins, and
// every error line carries that owner (`served by owner/repo`) so the
// availability runbook's relay step has a machine-derived target instead of
// a prose sentence nothing enforces (#692: the docs origin's deep probe was
// red for 9+ hours with no issue in hivecommons/docs because the relay was
// manual and unverified).
// Zero dependencies.
// Usage: node scripts/web-origins.mjs
//   WEB_ORIGINS_MAP overrides the map path for ad-hoc runs.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { certificateCoversHost, daysRemaining, fetchCertificate, hostCertificateProblems, DEFAULT_MIN_DAYS } from "./cert-expiry.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MAP_PATH = join(HERE, "..", "runbooks", "web-origins.md");

// Registered domains the org serves visitor-facing origins on. A link from a
// committed page or llms.txt to any https origin on one of these must have a
// row in the map (scripts/web-origins.test.mjs enforces it).
export const REGISTERED_DOMAINS = ["hivecommons.dev", "spektacular.dev"];

export const TIERS = ["apex", "front-door"];

// Same slow-origin threshold the apex probe applies (#518).
export const SLOW_SECONDS = 10;

// Rows of the map's table: `{ origin, probe, tier }` for every row whose first
// cell is a backticked https origin, plus `marker` when the table has an
// "Expected marker" column and the row fills it with a backticked string (a
// bare dash or an empty cell means no marker), plus `deepProbes` — an array of
// `{ probe, marker }` — when the table has a "Deep probes" column and the row
// fills it with one or more backticked URLs, each optionally followed by
// `->` and a backticked marker (#674), plus `owners` — the backticked
// `owner/repo` slugs the row's "Served from" cell names (#692), so a failure
// can name the repository that serves the origin. Header and separator rows
// are skipped.
export function parseMap(markdown) {
  const rows = [];
  let markerColumn = -1;
  let deepProbesColumn = -1;
  let servedFromColumn = -1;
  for (const line of markdown.split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    if (/^origin$/i.test(cells[0])) {
      markerColumn = cells.findIndex((c) => /^expected marker$/i.test(c));
      deepProbesColumn = cells.findIndex((c) => /^deep probes$/i.test(c));
      servedFromColumn = cells.findIndex((c) => /^served from$/i.test(c));
    }
    const origin = /^`(https:\/\/[^`]+)`$/.exec(cells[0]);
    if (!origin || cells.length < 3) continue;
    const probe = /^`([^`]+)`$/.exec(cells[1]);
    const row = { origin: origin[1], probe: probe ? probe[1] : "", tier: cells[cells.length - 1] };
    const marker = markerColumn >= 0 ? /^`([^`]+)`$/.exec(cells[markerColumn] ?? "") : null;
    if (marker) row.marker = marker[1];
    if (deepProbesColumn >= 0) {
      const deepProbes = parseDeepProbes(cells[deepProbesColumn] ?? "");
      if (deepProbes.length) row.deepProbes = deepProbes;
    }
    if (servedFromColumn >= 0) {
      const owners = parseServedBy(cells[servedFromColumn] ?? "");
      if (owners.length) row.owners = owners;
    }
    rows.push(row);
  }
  return rows;
}

// The `owner/repo` slugs a "Served from" cell names: backticked strings with
// a single slash, GitHub's owner/repo shape. Prose around them ("the hosted
// Hive service (`hivecommons/hive`)") and cells without a backticked slug
// ("this repository") are tolerated; whether a row needs exactly one owner is
// mapProblems' rule, not this parser's (#692).
export function parseServedBy(cell) {
  return [...cell.matchAll(/`([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)`/g)].map((m) => m[1]);
}

// One or more entries from a "Deep probes" cell: each is a backticked URL,
// optionally followed by `->` and a backticked marker. A dash or an empty
// cell means none.
export function parseDeepProbes(cell) {
  const entries = [];
  for (const m of cell.matchAll(/`([^`]+)`(?:\s*->\s*`([^`]+)`)?/g)) {
    const entry = { probe: m[1] };
    if (m[2]) entry.marker = m[2];
    entries.push(entry);
  }
  return entries;
}

export function isRegisteredHost(host, domains = REGISTERED_DOMAINS) {
  return domains.some((d) => host === d || host.endsWith("." + d));
}

// Problems with the map's own rows: a malformed origin, a duplicate, an
// unknown tier, a probe URL that is not on its row's origin, a front-door row
// whose "Served from" cell does not name exactly one owning repository, or a
// deep probe that is malformed, foreign to the row's origin or named twice.
export function mapProblems(rows) {
  const problems = [];
  if (!rows.length) return ["runbooks/web-origins.md has no origin rows"];
  const seen = new Set();
  for (const { origin, probe, tier, owners, deepProbes } of rows) {
    let url;
    try { url = new URL(origin); } catch { problems.push(`${origin} is not a URL`); continue; }
    if (url.origin !== origin) problems.push(`${origin} is not a bare origin (write it as ${url.origin})`);
    if (seen.has(origin)) problems.push(`${origin} has more than one row`);
    seen.add(origin);
    if (!TIERS.includes(tier)) problems.push(`${origin} has tier "${tier}", not one of ${TIERS.join(", ")}`);
    let probeUrl = null;
    try { probeUrl = new URL(probe); } catch { /* reported below */ }
    if (!probeUrl || probeUrl.origin !== url.origin) problems.push(`${origin}'s probe URL "${probe}" is not a URL on that origin`);
    if (!isRegisteredHost(url.hostname)) problems.push(`${origin} is not on a registered domain (${REGISTERED_DOMAINS.join(", ")}); add the domain to REGISTERED_DOMAINS in scripts/web-origins.mjs`);
    // A front-door origin is served by another repository, and a failure's
    // relay target comes from this cell (#692): require exactly one owner so
    // the error line's `served by owner/repo` cannot rot or go missing. The
    // apex row is served by this repository and names none.
    if (tier === "front-door") {
      if (!owners?.length) problems.push(`${origin}'s "Served from" cell names no owning repository: a front-door origin is served by another repository, and the cell must name that owner/repo in backticks so a failure's error line can point the relay at it (#692)`);
      if (owners?.length > 1) problems.push(`${origin}'s "Served from" cell names more than one owning repository (${owners.join(", ")}): name exactly the one repository that serves the origin`);
    }
    const deepSeen = new Set([probe]);
    for (const { probe: deepProbe } of deepProbes ?? []) {
      let deepUrl = null;
      try { deepUrl = new URL(deepProbe); } catch { /* reported below */ }
      if (!deepUrl || deepUrl.origin !== url.origin) problems.push(`${origin}'s deep probe "${deepProbe}" is not a URL on that origin`);
      if (deepSeen.has(deepProbe)) problems.push(`${origin} names "${deepProbe}" as a probe more than once (the row's probe URL and its deep probes must be distinct URLs)`);
      deepSeen.add(deepProbe);
    }
  }
  return problems;
}

// Distinct https origins on a registered domain that `text` links to.
export function linkedOrigins(text, domains = REGISTERED_DOMAINS) {
  const found = new Set();
  for (const m of text.matchAll(/https:\/\/([A-Za-z0-9.-]+)/g)) {
    // A link at the end of a sentence carries the full stop: drop it.
    const host = m[1].toLowerCase().replace(/\.+$/, "");
    if (isRegisteredHost(host, domains)) found.add(`https://${host}`);
  }
  return [...found];
}

// The prefix every error line for a front-door origin starts with: the origin
// and, when the row names one, the owning repository that serves it — the
// relay target the availability runbook's triage row acts on (#692).
export function originLabel(origin, owner) {
  return `front-door origin ${origin}${owner ? ` (served by ${owner})` : ""}`;
}

// Problems for one probed URL: `status` (0 on a transport failure), `seconds`
// the response time, `error` the transport error message if any, `body` the
// served text, `marker` the row's expected marker (checked only when both
// the row has a marker and the fetch kept a body) and `owner` the owning
// repository the row's "Served from" cell names, carried into the message.
export function probeProblems({ origin, probe, status, seconds, error, body, marker, owner }) {
  if (status !== 200) {
    return [`${originLabel(origin, owner)}: ${probe} returned HTTP ${status || "000"}${error ? ` (${error})` : ""} (expected 200) — follow runbooks/availability-failure.md`];
  }
  if (seconds >= SLOW_SECONDS) {
    return [`${originLabel(origin, owner)}: ${probe} answered 200 in ${seconds.toFixed(1)}s, over the ${SLOW_SECONDS}-second slow-origin threshold`];
  }
  if (marker && typeof body === "string" && !body.includes(marker)) {
    return [`${originLabel(origin, owner)}: ${probe} answered 200 but its body lacks the expected marker "${marker}" (a parked, placeholder or stale page?) — compare with the marker column in runbooks/web-origins.md (#623)`];
  }
  return [];
}

// Problems for one front-door origin's served certificate: `origin` the row's
// origin (for the message), `host` the hostname the certificate was read
// from, `cert` the peer certificate, `now` the clock and `owner` the owning
// repository the row's "Served from" cell names, carried into the message
// (#692). The read requires the certificate to cover the host, the way the
// apex read does (#566): the
// Pages edge answers a hostname whose certificate has lapsed with the
// `*.github.io` fallback, whose expiry is not that hostname's to report
// (#672). Empty when the certificate covers the host and has enough time
// left.
export function originCertProblems({ origin, host, cert, now = new Date(), owner }) {
  return hostCertificateProblems({ cert, host, requireCovered: true, now })
    .map((p) => `${originLabel(origin, owner)}: ${p}`);
}

// The `availability` job must keep running this tool.
export function wiringProblems(yaml) {
  const job = /^\s{2}availability:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return ["links.yml has no availability job to carry the front-door origin step"];
  if (!/run:[^\n]*node\s+scripts\/web-origins\.mjs/.test(job[1])) {
    return ["the availability job does not run scripts/web-origins.mjs: the front-door origins in runbooks/web-origins.md (the hosted-Hive CTA among them) go unmonitored (#508)"];
  }
  return [];
}

export async function fetchOnce(url) {
  const started = performance.now();
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(30000), headers: { "user-agent": "hivecommons-availability-probe/1.0 (+https://hivecommons.dev)" } });
    const body = await res.text();
    return { status: res.status, seconds: (performance.now() - started) / 1000, body };
  } catch (err) {
    return { status: 0, seconds: (performance.now() - started) / 1000, error: err.cause?.code || err.message };
  }
}

// Up to two retries for transient faults, as the apex probe allows; a pass
// that needed one is reported with a warning (#518).
export async function probe(url, { retryDelayMs = 5000 } = {}) {
  let result;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, retryDelayMs));
    result = await fetchOnce(url);
    if (result.status === 200 || (result.status && result.status < 500 && result.status !== 429)) return { ...result, retried: attempt > 0 };
  }
  return { ...result, retried: true };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rows = parseMap(readFileSync(process.env.WEB_ORIGINS_MAP || MAP_PATH, "utf8"));
  const problems = mapProblems(rows);
  const frontDoor = rows.filter((r) => r.tier === "front-door");
  if (!frontDoor.length) problems.push("runbooks/web-origins.md lists no front-door origin to probe");
  for (const row of problems.length ? [] : frontDoor) {
    // mapProblems has already required exactly one owner per front-door row
    // (#692); probing runs only on a clean map.
    const owner = row.owners?.length === 1 ? row.owners[0] : undefined;
    // The row's probe URL first, then each deep probe: same status, latency
    // and marker rule, its own URL (#674).
    for (const entry of [{ probe: row.probe, marker: row.marker }, ...(row.deepProbes ?? [])]) {
      const result = await probe(entry.probe);
      const found = probeProblems({ origin: row.origin, probe: entry.probe, marker: entry.marker, owner, ...result });
      if (!found.length && result.retried) console.log(`::warning::${entry.probe} answered 200 only after a retry past a transient fault — not a clean first-try pass (#518)`);
      console.log(`${entry.probe} returned HTTP ${result.status || "000"} in ${result.seconds.toFixed(2)}s`);
      problems.push(...found);
    }
    const host = new URL(row.origin).hostname;
    let cert = null;
    try { cert = await fetchCertificate({ host }); } catch (err) {
      problems.push(`${originLabel(row.origin, owner)}: could not read its TLS certificate (${err.message})`);
      continue;
    }
    // No expiry line for a certificate that does not cover the host it was
    // read from: the error below names that shape, and the foreign
    // certificate's expiry is not this host's to report (#566, #672).
    if (certificateCoversHost(cert, host)) {
      const days = daysRemaining(cert?.valid_to);
      console.log(`${host}'s TLS certificate expires ${cert?.valid_to ?? "(unreadable)"} (${days === null ? "unreadable expiry" : `${days} days left`}; minimum ${DEFAULT_MIN_DAYS})`);
    }
    problems.push(...originCertProblems({ origin: row.origin, host, cert, owner }));
  }
  for (const p of problems) console.error(`::error::${p}`);
  process.exit(problems.length ? 1 : 0);
}

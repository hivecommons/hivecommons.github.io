#!/usr/bin/env node
// Certificate-expiry gate for the live site's custom domain (#497). The
// scheduled availability probe in links.yml fails on a TLS failure only once
// it already blocks visitors: GitHub renews the Pages certificate for the
// custom domain roughly monthly, and a renewal that stalls for its whole
// renewal window passes every 200-and-body check silently — the first signal
// is the 6-hourly probe going red with HTTP 000 after the certificate has
// expired and browsers are already warning visitors. This tool opens one TLS
// connection to each origin the availability job speaks TLS to — the apex
// host and the www origin — reads the served certificate's `notAfter` and
// fails when fewer than CERT_MIN_DAYS days of validity remain, so a stalled
// renewal surfaces while the site is still up. The www origin's certificate
// is provisioned separately from the apex's, and once its renewal stalled
// past expiry the edge fell back to serving the `*.github.io` certificate
// there (#566): reading "whatever is served" would then have reported
// another hostname's remaining lifetime as this one's, so the www read also
// requires the served certificate to cover the hostname and names the
// unprovisioned shape when it does not. It reads only — no request body,
// nothing beyond the handshake leaves the runner — and a failure flows into
// the availability-alert tracking issue like any probe failure. Zero
// dependencies. See runbooks/availability-failure.md for recovery.
// Usage: node scripts/cert-expiry.mjs
//   CERT_HOST / CERT_PORT / CERT_MIN_DAYS override the defaults for tests
//   and ad-hoc runs against another host (a single host, read the apex way).
import { connect as tlsConnect } from "node:tls";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The apex host GitHub Pages issues the custom-domain certificate for — the
// same origin every availability probe reads.
export const DEFAULT_HOST = "hivecommons.dev";

// The www origin the availability job probes for a valid-TLS redirect to the
// apex (#496). GitHub provisions its certificate separately from the apex's,
// and the two renew on their own schedules: the apex's renewal completed
// while the www's stalled and the certificate expired unwatched (#566), so
// the expiry read must cover this origin too, not just the apex.
export const WWW_HOST = "www.hivecommons.dev";

// How many days of validity must remain before a renewal that has not
// completed is called out. GitHub renews roughly monthly, so 14 days is
// several missed renewal attempts, not the first.
export const DEFAULT_MIN_DAYS = 14;

// Whole days of validity `validTo` (a certificate `notAfter` string, e.g.
// "Jan 30 09:48:20 2027 GMT") has left at `now` — negative once expired — or
// null when the string is missing or not a date the check can read.
export function daysRemaining(validTo, now = new Date()) {
  if (validTo === undefined || validTo === null || validTo === "") return null;
  const expiry = new Date(validTo);
  if (Number.isNaN(expiry.getTime())) return null;
  return Math.floor((expiry - now) / 86400000);
}

// Problems for one served certificate: `validTo` its `notAfter` string (empty
// when none was read), `host` the name for messages, `minDays` the threshold,
// `now` the clock. Empty when the certificate has enough time left.
export function certificateProblems({ validTo, host = DEFAULT_HOST, minDays = DEFAULT_MIN_DAYS, now = new Date() }) {
  if (!validTo) return [`${host} served no certificate the check could read the expiry of`];
  const days = daysRemaining(validTo, now);
  if (days === null) return [`${host}'s certificate expiry "${validTo}" is not a date the check can read`];
  if (days < 0) return [`${host}'s TLS certificate expired ${-days} day(s) ago (${validTo}): visitors are already getting browser errors — follow runbooks/availability-failure.md`];
  if (days < minDays) return [`${host}'s TLS certificate expires in ${days} day(s) (${validTo}), below the ${minDays}-day minimum: GitHub's automatic renewal of the Pages certificate for the custom domain has not completed — re-trigger it before visitors see browser errors`];
  return [];
}

// Whether one SAN/CN pattern covers `host`: an exact match, or a wildcard
// matching exactly one extra label (`*.github.io` covers `dash.github.io`,
// not `www.hivecommons.dev` and not `hivecommons.dev`).
function certificateNameCovers(pattern, host) {
  if (pattern === host) return true;
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1); // ".github.io"
    const label = host.slice(0, host.length - suffix.length);
    return host.endsWith(suffix) && label !== "" && !label.includes(".");
  }
  return false;
}

// Whether `cert` (a tls.TLSSocket.getPeerCertificate object) is a
// certificate for `host`: one of its DNS SAN entries (the CN only when the
// certificate carries no SAN) covers the hostname. A certificate that does
// not cover the host is not that host's certificate — the #566 shape is the
// Pages edge serving `*.github.io` to `www.hivecommons.dev` once the www
// certificate lapsed — and reading its expiry would report another
// hostname's remaining lifetime as this one's.
export function certificateCoversHost(cert, host) {
  const wanted = String(host).toLowerCase();
  const names = String(cert?.subjectaltname ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => /^DNS:/i.test(entry))
    // A SAN may carry the root with a trailing dot (DNS:www.example.dev.);
    // strip it so the fully-qualified form still covers the host.
    .map((entry) => entry.slice(4).trim().toLowerCase().replace(/\.$/, ""))
    .filter(Boolean);
  if (names.length === 0) names.push(String(cert?.subject?.CN ?? "").toLowerCase());
  return names.some((name) => certificateNameCovers(name, wanted));
}

// Problems for one origin's served certificate: `cert` the peer certificate
// (its `valid_to` is the `notAfter` string daysRemaining reads), `host` the
// name for messages, `minDays` the threshold, `now` the clock, and
// `requireCovered` whether the certificate must cover `host` for its expiry
// to count as that host's (the www origin, #566). Empty when the certificate
// has enough time left.
export function hostCertificateProblems({ cert, host = DEFAULT_HOST, minDays = DEFAULT_MIN_DAYS, requireCovered = false, now = new Date() }) {
  const validTo = cert?.valid_to;
  if (!validTo) return [`${host} served no certificate the check could read the expiry of`];
  if (requireCovered && !certificateCoversHost(cert, host)) {
    return [`${host} is served a certificate that does not cover it (subject CN=${cert.subject?.CN ?? "none"}): the hostname's Pages certificate is not provisioned or has lapsed — re-save the custom domain (Settings → Pages) to re-trigger certificate provisioning, per runbooks/availability-failure.md`];
  }
  return certificateProblems({ validTo, host, minDays, now });
}

// The origins one run reads: the apex every availability probe speaks TLS
// to, and the www origin whose separately provisioned certificate once
// stalled past expiry unwatched (#566) — its read requires the served
// certificate to cover the hostname, because the edge answers with
// `*.github.io` while the www certificate is missing. Setting CERT_HOST
// replaces the list with that one host read the apex way — the override
// exists for the self-test's local fixture server and ad-hoc runs against
// another site — and CERT_PORT applies to every host in the run.
export function checkedHosts(env = process.env) {
  const port = Number(env.CERT_PORT || 443);
  if (env.CERT_HOST) return [{ host: env.CERT_HOST, port, requireCovered: false }];
  return [
    { host: DEFAULT_HOST, port, requireCovered: false },
    { host: WWW_HOST, port, requireCovered: true },
  ];
}

// The certificate `host:port` currently serves, as the object
// tls.TLSSocket.getPeerCertificate returns (its `valid_to` is the `notAfter`
// string daysRemaining reads). Rejects on connection error or on a handshake
// that never completes. Certificate verification is off: this step reads the
// expiry of whatever is served — a handshake that cannot complete at all is
// the probe step's transport failure to report, and reading the served
// certificate's expiry dates is still the point — and the self-test's
// fixture certificate is self-signed. Whether what is served is a
// certificate for the host asked about is a separate question, answered by
// certificateCoversHost: the www read requires it (#566), because the Pages
// edge answers a missing www certificate with `*.github.io`.
export function fetchCertificate({ host = DEFAULT_HOST, port = 443, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    // SNI must be a name, not an IP address (RFC 6066; Node warns otherwise).
    const servername = /^[0-9.:[\]]+$/.test(host) ? undefined : host;
    const socket = tlsConnect({ host, port, servername, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate(true);
      socket.end();
      resolve(cert);
    });
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error(`no TLS handshake from ${host}:${port} within ${timeoutMs} ms`)));
    socket.once("error", reject);
  });
}

// The `availability` job must keep running this gate: the #497 blind spot was
// exactly a check that did not exist, and nothing else notices a dropped step.
export function wiringProblems(yaml) {
  const job = /^\s{2}availability:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m.exec(yaml);
  if (!job) return ["links.yml has no availability job to carry the certificate-expiry step"];
  const problems = [];
  if (!/run:[^\n]*node\s+scripts\/cert-expiry\.mjs/.test(job[1])) {
    problems.push("the availability job does not run scripts/cert-expiry.mjs: a stalled Pages certificate renewal keeps every 200-and-body check green until the certificate expires (#497)");
  }
  return problems;
}

// The runbook's triage table must tell the on-call what the certificate
// threshold symptom is and what to do about it, the way it covers the
// wrong-content and rendering-asset symptoms (#439/#484), and the www
// origin's row must exist separately (#566): its certificate is provisioned
// apart from the apex's and fails on its own schedule.
export function runbookCertProblems(markdown) {
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  const problems = [];
  if (!rows.some((l) => /certificate/i.test(l) && /renew/i.test(l))) {
    problems.push("runbooks/availability-failure.md has no triage row for the certificate-expiry threshold symptom (the availability job now fails on it)");
  }
  if (!rows.some((l) => /www/i.test(l) && /certificate/i.test(l) && /provision/i.test(l))) {
    problems.push("runbooks/availability-failure.md has no triage row for the www origin's certificate symptom (the certificate-expiry check now reads that origin too, #566)");
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const minDays = Number(process.env.CERT_MIN_DAYS || DEFAULT_MIN_DAYS);
  const problems = [];
  // Read every origin before failing, so the log shows each certificate's
  // state the way the availability probe shows every page's.
  for (const { host, port, requireCovered } of checkedHosts()) {
    let cert = null;
    let fetchError = null;
    try {
      cert = await fetchCertificate({ host, port });
    } catch (err) {
      fetchError = err;
    }
    if (!cert || !cert.valid_to) {
      problems.push(`could not read a TLS certificate from ${host}:${port}${fetchError ? ` (${fetchError.message})` : ""}: the certificate-expiry check cannot verify what it cannot read`);
      continue;
    }
    const days = daysRemaining(cert.valid_to);
    const hostProblems = hostCertificateProblems({ cert, host, minDays, requireCovered });
    if (!requireCovered || certificateCoversHost(cert, host)) {
      console.log(`${host}'s TLS certificate expires ${cert.valid_to} (${days === null ? "unreadable expiry" : `${days} days left`}; minimum ${minDays})`);
    }
    // No expiry line for a certificate that does not cover the host it was
    // asked about: the error below names that shape, and the foreign
    // certificate's expiry is not this host's to report (#566).
    problems.push(...hostProblems);
  }
  for (const p of problems) console.error(`::error::${p}`);
  process.exit(problems.length ? 1 : 0);
}

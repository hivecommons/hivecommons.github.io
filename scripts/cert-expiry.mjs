#!/usr/bin/env node
// Certificate-expiry gate for the live site's custom domain (#497). The
// scheduled availability probe in links.yml fails on a TLS failure only once
// it already blocks visitors: GitHub renews the Pages certificate for the
// custom domain roughly monthly, and a renewal that stalls for its whole
// renewal window passes every 200-and-body check silently — the first signal
// is the 6-hourly probe going red with HTTP 000 after the certificate has
// expired and browsers are already warning visitors. This tool opens one TLS
// connection to the apex host, reads the served certificate's `notAfter` and
// fails when fewer than CERT_MIN_DAYS days of validity remain, so a stalled
// renewal surfaces while the site is still up. It reads only — no request
// body, nothing beyond the handshake leaves the runner — and a failure flows
// into the availability-alert tracking issue like any probe failure. Zero
// dependencies. See runbooks/availability-failure.md for recovery.
// Usage: node scripts/cert-expiry.mjs
//   CERT_HOST / CERT_PORT / CERT_MIN_DAYS override the defaults for tests
//   and ad-hoc runs against another host.
import { connect as tlsConnect } from "node:tls";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The apex host GitHub Pages issues the custom-domain certificate for — the
// same origin every availability probe reads.
export const DEFAULT_HOST = "hivecommons.dev";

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

// The certificate `host:port` currently serves, as the object
// tls.TLSSocket.getPeerCertificate returns (its `valid_to` is the `notAfter`
// string daysRemaining reads). Rejects on connection error or on a handshake
// that never completes. Certificate verification is off: this step reads the
// expiry of whatever is served — a certificate that fails verification is
// the probe step's transport failure to report, and reading its expiry dates
// is still the point — and the self-test's fixture certificate is self-signed.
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
// wrong-content and rendering-asset symptoms (#439/#484).
export function runbookCertProblems(markdown) {
  const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|"));
  if (!rows.some((l) => /certificate/i.test(l) && /renew/i.test(l))) {
    return ["runbooks/availability-failure.md has no triage row for the certificate-expiry threshold symptom (the availability job now fails on it)"];
  }
  return [];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.CERT_HOST || DEFAULT_HOST;
  const port = Number(process.env.CERT_PORT || 443);
  const minDays = Number(process.env.CERT_MIN_DAYS || DEFAULT_MIN_DAYS);
  let cert = null;
  let fetchError = null;
  try {
    cert = await fetchCertificate({ host, port });
  } catch (err) {
    fetchError = err;
  }
  if (!cert || !cert.valid_to) {
    console.error(`::error::could not read a TLS certificate from ${host}:${port}${fetchError ? ` (${fetchError.message})` : ""}: the certificate-expiry check cannot verify what it cannot read`);
    process.exit(1);
  }
  const days = daysRemaining(cert.valid_to);
  const problems = certificateProblems({ validTo: cert.valid_to, host, minDays });
  console.log(`${host}'s TLS certificate expires ${cert.valid_to} (${days === null ? "unreadable expiry" : `${days} days left`}; minimum ${minDays})`);
  for (const p of problems) console.error(`::error::${p}`);
  process.exit(problems.length ? 1 : 0);
}

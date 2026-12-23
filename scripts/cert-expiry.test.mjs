#!/usr/bin/env node
// Self-test for scripts/cert-expiry.mjs, the certificate-expiry step the
// scheduled availability job runs after the live probe (#497): every
// 200-and-body check passes while the custom domain's certificate is days
// from expiry, because GitHub's roughly-monthly renewal of the Pages
// certificate is invisible to them — a renewal that stalls surfaced only as
// the probe failing with HTTP 000 after visitors were already getting
// browser errors. The www origin's certificate is provisioned separately
// from the apex's, and once its renewal stalled past expiry the Pages edge
// fell back to serving `*.github.io` there (#566): the gate therefore also
// reads that origin, and requires the served certificate to cover the
// hostname before counting its expiry as the hostname's. Fixtures cover each
// verdict — a certificate with time left, one exactly at the threshold, one
// below it, one already expired, an unreadable expiry, no certificate
// served, a foreign certificate served to the www origin — the
// name-attribution rule, the host list the default run reads, the wiring of
// the step into links.yml, the runbook's triage rows, and the certificate
// fetch itself (a local TLS server with a fixture certificate, a refused
// connection, a stalled handshake) and the CLI end to end against that local
// server. Zero dependencies.
// Usage: node --test scripts/cert-expiry.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer as createTlsServer } from "node:tls";
import { createServer as createNetServer } from "node:net";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { DEFAULT_HOST, DEFAULT_MIN_DAYS, WWW_HOST, daysRemaining, certificateProblems, certificateCoversHost, hostCertificateProblems, checkedHosts, fetchCertificate, wiringProblems, runbookCertProblems } from "./cert-expiry.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const TOOL = join(HERE, "cert-expiry.mjs");
const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const RUNBOOK = join(ROOT, "runbooks", "availability-failure.md");
const NOW = new Date("2026-12-22T12:00:00Z");

// A throwaway self-signed pair (CN=fixture.hivecommons.test) whose expiry is
// pinned below; only the local TLS server in this file ever presents it.
const FIXTURE_CERT = `-----BEGIN CERTIFICATE-----
MIIDTDCCAjSgAwIBAgIUPtBSqSmKrxjIzTxCg7kzBaMDWPwwDQYJKoZIhvcNAQEL
BQAwIzEhMB8GA1UEAwwYZml4dHVyZS5oaXZlY29tbW9ucy50ZXN0MB4XDTI2MTIy
MjE1MDM1MVoXDTQ2MTIxNzE1MDM1MVowIzEhMB8GA1UEAwwYZml4dHVyZS5oaXZl
Y29tbW9ucy50ZXN0MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtdrg
+t3JQi8O6pg6CATYTL43qMXijkWcO2Juz4u0bmZcfnNjFZlMwV4/WMqS16QcvhAf
YWn/X5NHprC27ZRpl67b9S2S3UpXm9G1X1iwc/20GsZBMKmZAyfJGlvlVmTUUhJw
dDokdtnwBHfSrDpP0m8pkFAkIqeFfvg7lRrxsQDT6zBpYABHMJ6QnfwwZEmnu+Wn
aU7N0cE+hbUcfCLAhRkx8mA5wptDZqzAhrJkkQpEzodE/S2DziX9SVvzTBf9RljN
wCeSHB9yEQD6MBJMSlBhd96g6ZlAs5dCEWZ232tyrk0xjZYrwYkt49ozYZWKWzb6
QWp4lBQGJu8mXwmYxwIDAQABo3gwdjAdBgNVHQ4EFgQUMFCKBmi7z/f7Chy2UDT9
jlp1fPowHwYDVR0jBBgwFoAUMFCKBmi7z/f7Chy2UDT9jlp1fPowDwYDVR0TAQH/
BAUwAwEB/zAjBgNVHREEHDAaghhmaXh0dXJlLmhpdmVjb21tb25zLnRlc3QwDQYJ
KoZIhvcNAQELBQADggEBABuQTI7fDFihOYYkUb6GqrXQYgVy9G+RNjDO16dUGEi4
UivNeg9ymk4EFDhszqGL08QgK5foCVXC3qvezhG/sjJdlxOpnBLQJw1bltSljLlG
MpKLujH7XYRhTDJvSaK0o2ZbzQyuwSe+478wdg5bVuwxa2rjSLNuCnN8MXeTdsny
Ize1yRXVpt1NJfTvsp301ooJA3L1kkGEtu/7/mNjseN8hU/q2DuzOq6B3YXsmz7U
9mRtcTjS1hALFh0NKCYP/Y5Asq8LDS/Aw8aIjkRaspRqXC1ho3ZbNyFmIb0sl0wU
2YItEpIoaroSBpFT+zZCOFGqHRL79FkYTEtI4r13jh0=
-----END CERTIFICATE-----`;
const FIXTURE_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQC12uD63clCLw7q
mDoIBNhMvjeoxeKORZw7Ym7Pi7RuZlx+c2MVmUzBXj9YypLXpBy+EB9haf9fk0em
sLbtlGmXrtv1LZLdSleb0bVfWLBz/bQaxkEwqZkDJ8kaW+VWZNRSEnB0OiR22fAE
d9KsOk/SbymQUCQip4V++DuVGvGxANPrMGlgAEcwnpCd/DBkSae75adpTs3RwT6F
tRx8IsCFGTHyYDnCm0NmrMCGsmSRCkTOh0T9LYPOJf1JW/NMF/1GWM3AJ5IcH3IR
APowEkxKUGF33qDpmUCzl0IRZnbfa3KuTTGNlivBiS3j2jNhlYpbNvpBaniUFAYm
7yZfCZjHAgMBAAECggEAPdnt/yUD2KDMv/l6c1PChYeEwsBbJ+yBEKmP6sMnYQ0r
lE6GesgjFPmLLhXoD7Pfmr09DxLQKp+bFRSxguihaVettBwGAYHRfku7FmzBxxGY
+ipH7dchFbOocHCk9ddhZ3CiEsXbtRi2y649VxqWH4pzZoP7ZlX3z5F6ImKBpaN/
tfq4ehnvD+wt9U2/KHdwGsF2ZV2wS9jb3IDc1P/XhKrK082m8+zi+rZ2nSiye+7f
SFAiLPizMrRg4GJnC3bk4cAjNMXEY0EnsE0/NCsMCP35AFT2qlM3G3mQjXQOqBZg
fql7CxPg/CKgJFB/J4iwYUWvRknjrsav36VlsXLpUQKBgQD9/DRZuB21Dj9oZVSA
NHtSwSKNcfR6bNiJ5LEGfznKS4uCrqsFGlo+rT/Xa2PtxdiZpX25bi+oCqd7jfUh
FCP05JVDI4WE/x8JPKVNrt7OYE+ZhO7/QrdPqtfo6i2FPPy/7MP7CTkECoVg7Fbh
a+lt8FzXen/PNlCy6y2gl9pTWwKBgQC3TDESDuaIAZRPmQRvgD1odLEIqQwd8s3V
h3zwOhgc+CGprQrf+M+4Zll8WSwmqtY2F4SW6n5rVSbEMsMBj6c3n6f3bte92vH/
Guk4ZfqXzP3uz4RN70MiRheq2Hl3FpRcvp58i8XIUhEBU9hE47BK4tLHeMhSZPin
ZDbiMwtoBQKBgGV/ejQ4fbazIOfJRsGNN5NUl0hLN9YM1WQVviDIiwGquu/YeYOq
ilHtzkt6IQ8ON4b/OYT24ZiX2WJo0oMLl2rwRi30bhE+GtsIH08yCNwUZPsGwrPD
p5nwviPYIaTTQHY6Wf9iKiTRR4f6KqYfB8PlgFSkIZtfK1S04yEATkFtAoGATGyT
JSFbUye9a7a0F71TXUMSMTcymyYKVlZobEz8ks+OUY2ZtCqsiQj7lJIli3W9XM5P
dREOZrgZMsKrdfIsWU/TG6J2h21Lav8QcHhslHBfC/wwAMKarialZZFei525fDXq
JKmubEhzWKdZy9dXQNHz6kFc3KXG2xw4mfWIcvUCgYBcjspQdzgUGVjiN4ewo70/
kwQ7Leb7hy1u2jMsKwYCZJkBUz0dTRGqfX3OotC77b+vsebLvwxfMl7gi0PW8y95
6hlB7022NFF/JEG9d1in7ip4X3Ndvr9cM9/9SgayttV0TEkNy2TBHxBI/NqdGLiD
y/knGfGhPgNxrSfUqr9apw==
-----END PRIVATE KEY-----`;

const listen = (server) => new Promise((r) => server.listen(0, "127.0.0.1", r));
const closed = (server) => new Promise((r) => server.close(r));

// A local TLS server presenting the fixture certificate, alive for the body.
async function withFixtureServer(body) {
  const server = createTlsServer({ cert: FIXTURE_CERT, key: FIXTURE_KEY }, (s) => s.end());
  await listen(server);
  try {
    await body(server.address().port);
  } finally {
    await closed(server);
  }
}

test("fixture: daysRemaining floors a notAfter string to whole days and rejects what it cannot parse", () => {
  assert.equal(daysRemaining("Jan 1 00:00:00 2027 GMT", NOW), 9, "9.5 days floors to 9");
  assert.equal(daysRemaining("Dec 22 18:00:00 2026 GMT", NOW), 0, "half a day left floors to 0");
  assert.equal(daysRemaining("Dec 22 00:00:00 2026 GMT", NOW), -1, "half a day past floors to -1");
  assert.equal(daysRemaining("Jan 30 09:48:20 2027 GMT", new Date("2026-11-01T00:00:00Z")), 90, "the live certificate from the issue's evidence: 2026-11-01 to 2027-01-30 is 90 whole days");
  assert.equal(daysRemaining("not a date", NOW), null);
  assert.equal(daysRemaining("", NOW), null);
  assert.equal(daysRemaining(null, NOW), null);
  assert.equal(daysRemaining(undefined, NOW), null);
});

test("fixture: certificateProblems returns each verdict", () => {
  const at = (days) => new Date(NOW.getTime() + days * 86400000).toUTCString();
  assert.deepEqual(certificateProblems({ validTo: at(100), now: NOW }), []);
  assert.deepEqual(certificateProblems({ validTo: at(DEFAULT_MIN_DAYS), minDays: DEFAULT_MIN_DAYS, now: NOW }), [],
    "exactly at the threshold still passes");
  assert.deepEqual(certificateProblems({ validTo: at(13), minDays: DEFAULT_MIN_DAYS, now: NOW }),
    ["hivecommons.dev's TLS certificate expires in 13 day(s) (" + at(13) + "), below the 14-day minimum: GitHub's automatic renewal of the Pages certificate for the custom domain has not completed — re-trigger it before visitors see browser errors"]);
  assert.deepEqual(certificateProblems({ validTo: at(-3), minDays: DEFAULT_MIN_DAYS, now: NOW }),
    ["hivecommons.dev's TLS certificate expired 3 day(s) ago (" + at(-3) + "): visitors are already getting browser errors — follow runbooks/availability-failure.md"]);
  assert.deepEqual(certificateProblems({ validTo: "not a date", now: NOW }),
    ['hivecommons.dev\'s certificate expiry "not a date" is not a date the check can read']);
  assert.deepEqual(certificateProblems({ validTo: "", now: NOW }),
    ["hivecommons.dev served no certificate the check could read the expiry of"]);
});

test("fixture: certificateCoversHost matches the names a certificate is for", () => {
  const apex = { subject: { CN: "hivecommons.dev" }, subjectaltname: "DNS:hivecommons.dev" };
  const both = { subject: { CN: "hivecommons.dev" }, subjectaltname: "DNS:hivecommons.dev,DNS:www.hivecommons.dev" };
  const dotted = { subject: { CN: "www.hivecommons.dev" }, subjectaltname: "DNS:www.hivecommons.dev." };
  const githubio = { subject: { CN: "*.github.io" }, subjectaltname: "DNS:*.github.io,DNS:*.github.io." };
  const wildcard = { subject: { CN: "*.hivecommons.dev" }, subjectaltname: "DNS:*.hivecommons.dev" };
  const cnOnly = { subject: { CN: "www.hivecommons.dev" } };
  const cnWildcard = { subject: { CN: "*.github.io" } };
  assert.equal(certificateCoversHost(apex, "hivecommons.dev"), true, "an exact SAN entry covers the host");
  assert.equal(certificateCoversHost(both, "www.hivecommons.dev"), true, "a listed www SAN entry covers the www host");
  assert.equal(certificateCoversHost(both, "other.hivecommons.dev"), false, "a SAN entry for another host covers nothing");
  assert.equal(certificateCoversHost(dotted, "www.hivecommons.dev"), true, "a trailing-dot SAN entry covers the host");
  assert.equal(certificateCoversHost(githubio, "www.hivecommons.dev"), false, "*.github.io does not cover www.hivecommons.dev — the #566 fallback shape the edge serves");
  assert.equal(certificateCoversHost(githubio, "dash.github.io"), true, "a wildcard covers its own domain's subdomains");
  assert.equal(certificateCoversHost(wildcard, "www.hivecommons.dev"), true, "a one-label wildcard covers the www host");
  assert.equal(certificateCoversHost(wildcard, "a.b.hivecommons.dev"), false, "a wildcard covers exactly one extra label");
  assert.equal(certificateCoversHost(wildcard, "hivecommons.dev"), false, "a wildcard does not cover the domain it is rooted at");
  assert.equal(certificateCoversHost(cnOnly, "www.hivecommons.dev"), true, "the CN is read when the certificate carries no SAN");
  assert.equal(certificateCoversHost(cnWildcard, "www.hivecommons.dev"), false, "a wildcard CN does not cover another domain's host");
  assert.equal(certificateCoversHost({ subject: {} }, "www.hivecommons.dev"), false, "a certificate with no SAN and no CN covers nothing");
  assert.equal(certificateCoversHost(null, "www.hivecommons.dev"), false, "no certificate covers nothing");
});

test("fixture: hostCertificateProblems applies the www attribution rule and the shared threshold", () => {
  const at = (days) => new Date(NOW.getTime() + days * 86400000).toUTCString();
  const wwwCert = (validTo) => ({ subject: { CN: "www.hivecommons.dev" }, subjectaltname: "DNS:www.hivecommons.dev", valid_to: validTo });
  const githubio = { subject: { CN: "*.github.io" }, subjectaltname: "DNS:*.github.io", valid_to: "Mar 10 00:00:00 2027 GMT" };
  // A certificate that does not cover the www hostname is not that host's
  // certificate: the #566 shape, named with its recovery action instead of
  // being read as the hostname's remaining lifetime.
  assert.deepEqual(hostCertificateProblems({ cert: githubio, host: WWW_HOST, requireCovered: true, now: NOW }),
    ["www.hivecommons.dev is served a certificate that does not cover it (subject CN=*.github.io): the hostname's Pages certificate is not provisioned or has lapsed — re-save the custom domain (Settings → Pages) to re-trigger certificate provisioning, per runbooks/availability-failure.md"]);
  // A certificate with no subject at all is still reported, naming the
  // missing CN as "none" rather than throwing.
  assert.deepEqual(hostCertificateProblems({ cert: { valid_to: githubio.valid_to }, host: WWW_HOST, requireCovered: true, now: NOW }),
    ["www.hivecommons.dev is served a certificate that does not cover it (subject CN=none): the hostname's Pages certificate is not provisioned or has lapsed — re-save the custom domain (Settings → Pages) to re-trigger certificate provisioning, per runbooks/availability-failure.md"]);
  // A covering certificate gets the same verdicts as the apex's (#497).
  assert.deepEqual(hostCertificateProblems({ cert: wwwCert(at(30)), host: WWW_HOST, requireCovered: true, now: NOW }), []);
  assert.deepEqual(hostCertificateProblems({ cert: wwwCert(at(9)), host: WWW_HOST, requireCovered: true, now: NOW }),
    ["www.hivecommons.dev's TLS certificate expires in 9 day(s) (" + at(9) + "), below the 14-day minimum: GitHub's automatic renewal of the Pages certificate for the custom domain has not completed — re-trigger it before visitors see browser errors"]);
  assert.deepEqual(hostCertificateProblems({ cert: wwwCert(at(-2)), host: WWW_HOST, requireCovered: true, now: NOW }),
    ["www.hivecommons.dev's TLS certificate expired 2 day(s) ago (" + at(-2) + "): visitors are already getting browser errors — follow runbooks/availability-failure.md"]);
  assert.deepEqual(hostCertificateProblems({ cert: null, host: WWW_HOST, requireCovered: true, now: NOW }),
    ["www.hivecommons.dev served no certificate the check could read the expiry of"]);
  // The apex read keeps its own semantics (#497): read whatever is served.
  assert.deepEqual(hostCertificateProblems({ cert: githubio, host: DEFAULT_HOST, now: NOW }), []);
});

test("fixture: checkedHosts reads the apex and www origins, or one override host", () => {
  assert.deepEqual(checkedHosts({}), [
    { host: DEFAULT_HOST, port: 443, requireCovered: false },
    { host: WWW_HOST, port: 443, requireCovered: true },
  ], "the default run must keep reading the www origin's certificate (#566): its renewal once stalled past expiry unwatched");
  assert.deepEqual(checkedHosts({ CERT_HOST: "fixture.hivecommons.test", CERT_PORT: "9443" }),
    [{ host: "fixture.hivecommons.test", port: 9443, requireCovered: false }], "CERT_HOST replaces the list with one host read the apex way");
  assert.deepEqual(checkedHosts({ CERT_PORT: "9443" }), [
    { host: DEFAULT_HOST, port: 9443, requireCovered: false },
    { host: WWW_HOST, port: 9443, requireCovered: true },
  ], "CERT_PORT applies to every host in the run");
});

const WIRED_YAML = `name: Link check

on:
  push:
    branches: [main]
  schedule:
    - cron: "43 */6 * * *"

jobs:
  availability:
    if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check live Pages availability
        run: |
          curl https://hivecommons.dev/
      - name: Check the custom domain's TLS certificate expiry
        run: node scripts/cert-expiry.mjs
`;

test("fixture: a wired availability job passes; a dropped step is reported", () => {
  assert.deepEqual(wiringProblems(WIRED_YAML), []);
  assert.deepEqual(wiringProblems("name: x\njobs:\n  links:\n"), ["links.yml has no availability job to carry the certificate-expiry step"]);
  const noStep = WIRED_YAML.replace("      - name: Check the custom domain's TLS certificate expiry\n        run: node scripts/cert-expiry.mjs\n", "");
  assert.deepEqual(wiringProblems(noStep),
    ["the availability job does not run scripts/cert-expiry.mjs: a stalled Pages certificate renewal keeps every 200-and-body check green until the certificate expires (#497)"]);
});

test("fixture: the runbook must carry triage rows for the certificate threshold and www symptoms", () => {
  const RUNBOOK_WITH_ROWS = `| Symptom | Cause | Action |
|---------|-------|--------|
| Custom domain fails, default host works | expired/unprovisioned certificate | re-trigger certificate provisioning |
| Certificate check fails: below the 14-day expiry threshold | renewal of the Pages certificate has stalled | re-trigger certificate provisioning |
| Certificate check fails: the www origin's certificate is below the threshold, expired, or the check names a certificate that does not cover it | renewal of the separately provisioned www certificate stalled, or it was never (re-)provisioned | re-trigger certificate provisioning |
`;
  assert.deepEqual(runbookCertProblems(RUNBOOK_WITH_ROWS), []);
  const RUNBOOK_WITHOUT_ROWS = `| Symptom | Cause | Action |
|---------|-------|--------|
| Custom domain fails, default host works | expired/unprovisioned certificate | re-trigger certificate provisioning |
| Certificate check fails: below the 14-day expiry threshold | renewal of the Pages certificate has stalled | re-trigger certificate provisioning |
`;
  assert.deepEqual(runbookCertProblems(RUNBOOK_WITHOUT_ROWS),
    ["runbooks/availability-failure.md has no triage row for the www origin's certificate symptom (the certificate-expiry check now reads that origin too, #566)"]);
  const RUNBOOK_WITHOUT_ANY = `| Symptom | Cause | Action |
|---------|-------|--------|
| Custom domain fails, default host works | expired/unprovisioned certificate | re-trigger certificate provisioning |
`;
  assert.deepEqual(runbookCertProblems(RUNBOOK_WITHOUT_ANY),
    ["runbooks/availability-failure.md has no triage row for the certificate-expiry threshold symptom (the availability job now fails on it)",
      "runbooks/availability-failure.md has no triage row for the www origin's certificate symptom (the certificate-expiry check now reads that origin too, #566)"]);
});

test("live: links.yml runs the certificate-expiry step and the runbook triages its symptom", () => {
  assert.deepEqual(wiringProblems(readFileSync(WORKFLOW, "utf8")), []);
  assert.deepEqual(runbookCertProblems(readFileSync(RUNBOOK, "utf8")), []);
});

test("fetchCertificate reads the served certificate from a real TLS handshake", async () => {
  await withFixtureServer(async (port) => {
    for (const host of ["127.0.0.1", "localhost"]) {
      const cert = await fetchCertificate({ host, port });
      assert.equal(cert.subject?.CN, "fixture.hivecommons.test", host);
      assert.match(cert.valid_to, /GMT$/);
      assert.ok(daysRemaining(cert.valid_to) > 1000, `${host}: the fixture certificate must still be far from expiry (got ${cert.valid_to})`);
      assert.equal(certificateCoversHost(cert, "fixture.hivecommons.test"), true, `${host}: a certificate read over TLS still covers the name it was issued for`);
      assert.equal(certificateCoversHost(cert, WWW_HOST), false, `${host}: the fixture certificate does not cover the live www origin`);
    }
  });
});

test("fetchCertificate rejects on a refused connection and on a handshake that never completes", async () => {
  // A port nothing listens on: reserve it, then close the listener.
  const gone = createNetServer();
  await listen(gone);
  const port = gone.address().port;
  await closed(gone);
  await assert.rejects(fetchCertificate({ host: "127.0.0.1", port }), /ECONNREFUSED|connect/);
  // A listener that accepts but never handshakes: the read must time out.
  // Its accepted sockets are tracked and destroyed in teardown — the handler
  // never ends them, so close() alone would wait on them forever.
  const silent = createNetServer();
  const accepted = [];
  silent.on("connection", (s) => accepted.push(s));
  await listen(silent);
  try {
    await assert.rejects(fetchCertificate({ host: "127.0.0.1", port: silent.address().port, timeoutMs: 300 }), /no TLS handshake/);
  } finally {
    for (const s of accepted) s.destroy();
    await closed(silent);
  }
});

// Run the CLI as a real child process. Spawned async, not spawnSync: the
// fixture TLS server lives in this process, and a synchronous spawn would
// freeze the event loop the server needs to accept the child's handshake.
const runCli = (env) => new Promise((resolve) => {
  const child = spawn(process.execPath, [TOOL], { env: { ...process.env, ...env } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => { stdout += d; });
  child.stderr.on("data", (d) => { stderr += d; });
  child.on("close", (status) => resolve({ status, stdout, stderr }));
});

test("CLI: passes on a certificate with time left, fails below the threshold and when nothing is served", async () => {
  await withFixtureServer(async (port) => {
    const base = { CERT_HOST: "127.0.0.1", CERT_PORT: String(port) };
    const ok = await runCli({ ...base, CERT_MIN_DAYS: "14" });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /127\.0\.0\.1's TLS certificate expires .* GMT \(\d+ days left; minimum 14\)/);

    const low = await runCli({ ...base, CERT_MIN_DAYS: "99999" });
    assert.equal(low.status, 1, low.stdout + low.stderr);
    assert.match(low.stderr, /::error::127\.0\.0\.1's TLS certificate expires in \d+ day\(s\).*below the 99999-day minimum/);
  });

  const gone = createNetServer();
  await listen(gone);
  const port = gone.address().port;
  await closed(gone);
  const unreachable = await runCli({ CERT_HOST: "127.0.0.1", CERT_PORT: String(port), CERT_MIN_DAYS: "14" });
  assert.equal(unreachable.status, 1, unreachable.stdout + unreachable.stderr);
  assert.match(unreachable.stderr, /::error::could not read a TLS certificate from 127\.0\.0\.1:\d+ \(.*ECONNREFUSED/);
});

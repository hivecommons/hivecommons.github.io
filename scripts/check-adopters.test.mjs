#!/usr/bin/env node
// Self-test for scripts/check-adopters.mjs, the adopters-drift step the links
// job runs after the link check (#499): the homepage adopters band, its
// production note and llms.txt's adopters sentence are hand-copied from hive's
// ADOPTERS.md — the file the site names as the list and invites adopters to PR
// directly — so the site's strongest social-proof claim could silently go
// stale while llms-txt.test.mjs only kept the copies equal to each other.
// Fixtures cover the ADOPTERS.md table reader (linked and plain organization
// cells, the three documented tiers — plain and kept with a dated "(until …)"
// qualifier — and an unknown one, a row that lost the
// 4-column shape, a missing table, a header without its separator), the
// band/note/llms.txt readers, every drift verdict in both directions, the
// wiring of the step into links.yml (the step and its warn-vs-fail flag), and
// the CLI end to end against a local server serving a table derived from the
// committed band, plus drift, fetch failure and --warn. Zero dependencies.
// Usage: node --test scripts/check-adopters.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import {
  ADOPTERS_URL, TIERS, adoptersProblems, bandAdopters, llmsProductionAdopters,
  markdownCellName, noteProductionAdopters, parseAdoptersTable, splitProseList, wiringProblems,
} from "./check-adopters.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const TOOL = join(HERE, "check-adopters.mjs");
const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const INDEX_HTML = readFileSync(join(ROOT, "index.html"), "utf8");
const LLMS_TXT = readFileSync(join(ROOT, "llms.txt"), "utf8");

// --- fixtures -----------------------------------------------------------------

const TABLE_MD = `# Adopters

Intro prose, no table yet.

| Tier | Meaning | Note |
| --- | --- | --- |
| not | the | adopters table |

| a | b | c | d |
| --- | --- | --- | --- |

| Organization | Description | Wrong | Further Information |
| [Decoy](https://example.com) | wrong third column | Production | |

| Organization | Description | Maturity Level | Further Information |
| not | a | separator | row |

| Organization | Description | Maturity Level | Further Information |
| --- | --- | --- | --- |
| [Linked Org](https://example.com/linked) | desc | Production | |
| Plain Org | desc | pre-production | |
| Eval Org | desc | Evaluation | |
| Ended Org | desc | production (until 2026-12-17) | |
|   |   |   |   |
| Odd Org | desc | Production
| Weird Org | desc | Experimental | |
| [Last Org](https://example.com/last) | desc | PRODUCTION | https://example.com/last |

After the table.
`;

test("fixture: splitProseList splits every prose-list shape and drops empties", () => {
  assert.deepEqual(splitProseList("A, B, C and D."), ["A", "B", "C", "D"]);
  assert.deepEqual(splitProseList("A, B, C, and D."), ["A", "B", "C", "D"]);
  assert.deepEqual(splitProseList("A and B."), ["A", "B"]);
  assert.deepEqual(splitProseList("A."), ["A"]);
  assert.deepEqual(splitProseList(" A , , B  and  C "), ["A", "B", "C"]);
  // A period inside a name survives; only the trailing sentence period goes.
  assert.deepEqual(splitProseList("A, B and tunaos.org."), ["A", "B", "tunaos.org"]);
  assert.deepEqual(splitProseList(""), []);
  // Nullish input takes the `?? ""` default rather than crashing: the note and
  // llms.txt readers guard the sentence themselves, so this is the floor the
  // helper promises its callers.
  assert.deepEqual(splitProseList(undefined), []);
  assert.deepEqual(splitProseList(null), []);
});

test("fixture: markdownCellName reads a linked cell's text and passes plain text through", () => {
  assert.equal(markdownCellName("[Linked Org](https://example.com)"), "Linked Org");
  assert.equal(markdownCellName("  Plain   Org "), "Plain Org");
  assert.equal(markdownCellName(""), "");
});

test("fixture: parseAdoptersTable reads the documented schema, skips blank rows, canonicalises tiers and reports the rest", () => {
  const { adopters, problems } = parseAdoptersTable(TABLE_MD);
  assert.deepEqual(adopters, [
    { name: "Linked Org", maturity: "Production" },
    { name: "Plain Org", maturity: "Pre-production" },
    { name: "Eval Org", maturity: "Evaluation" },
    { name: "Ended Org", maturity: "Production", until: "2026-12-17" },
    { name: "Last Org", maturity: "Production" },
  ]);
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.ok(problems.some((p) => p.includes("Odd Org") && p.includes("4-column shape")), problems.join("\n"));
  assert.ok(problems.some((p) => p.includes('"Weird Org"') && p.includes("Experimental") && p.includes(TIERS.join(", "))), problems.join("\n"));
  // The same document with no adopters table at all — and no input at all — is
  // a problem, not a crash or a vacuous pass.
  const missing = parseAdoptersTable("# Adopters\n\nNo table here.\n");
  assert.deepEqual(missing.adopters, []);
  assert.equal(missing.problems.length, 1);
  assert.match(missing.problems[0], /no longer carries the adopters table/);
  assert.deepEqual(parseAdoptersTable(undefined).problems, missing.problems);
  // A header row that ends the input has no separator under it to check.
  assert.deepEqual(parseAdoptersTable("# Adopters\n| Organization | Description | Maturity Level | Further Information |").problems, missing.problems);
});

const BAND_HTML = `<div class="adopters">
<ul class="logo-strip">
<li><a href="https://example.com/a"><img src="/a.png" alt="Org A"><span>Org A</span></a></li>
<li><a href="#x"><img src="/b.png" alt="Org &amp; B"><span>Org &amp; B<span class="sr-only">: watch the talk</span></span></a></li>
<li><a href="https://example.com/c"><img src="/c.png" alt="No label"></a></li>
</ul>
<p class="adopters-note">Org A, Org &amp; B, and Org C run Hive in production. The others are pre-production.</p>
</div>`;

test("fixture: bandAdopters reads the logo labels, strips sr-only spans and decodes entities", () => {
  assert.deepEqual(bandAdopters(BAND_HTML), ["Org A", "Org & B"]);
  assert.deepEqual(bandAdopters("<p>no band</p>"), null);
  assert.deepEqual(bandAdopters('<ul class="logo-strip"><li><span>Un_CLOSED</span></li>'), null);
});

test("fixture: noteProductionAdopters reads the note's sentence and reports its absence as null", () => {
  assert.deepEqual(noteProductionAdopters(BAND_HTML), ["Org A", "Org & B", "Org C"]);
  assert.deepEqual(noteProductionAdopters('<p class="adopters-note">No sentence.</p>'), null);
  assert.deepEqual(noteProductionAdopters("<p>no note</p>"), null);
});

test("fixture: llmsProductionAdopters reads llms.txt's sentence and reports its absence as null", () => {
  assert.deepEqual(llmsProductionAdopters("Hive runs in production at Org A, Org B and Org C; other adopters are pre-production.\n"), ["Org A", "Org B", "Org C"]);
  // The real llms.txt sentence shape: an adopter whose name is a domain must
  // not truncate the capture at its period (#537 review).
  assert.deepEqual(llmsProductionAdopters("Hive runs in production at KubeStellar Console, tunaos.org and Project Bluefin; other adopters are pre-production.\n"), ["KubeStellar Console", "tunaos.org", "Project Bluefin"]);
  assert.deepEqual(llmsProductionAdopters("Hive runs in production at tunaos.org.\n"), ["tunaos.org"]);
  assert.deepEqual(llmsProductionAdopters("Hive runs in production at Org A. Rest.\n"), ["Org A"]);
  assert.deepEqual(llmsProductionAdopters("Nothing about production.\n"), null);
  assert.deepEqual(llmsProductionAdopters(undefined), null);
});

const TABLE = {
  adopters: [
    { name: "Org A", maturity: "Production" },
    { name: "Org B", maturity: "Pre-production" },
    { name: "Org C", maturity: "Production" },
  ],
  problems: [],
};

test("fixture: a site matching the table on every surface reports nothing", () => {
  assert.deepEqual(adoptersProblems({ band: ["Org A", "Org B", "Org C"], noteProduction: ["Org A", "Org C"], llmsProduction: ["Org A", "Org C"], table: TABLE }), []);
});

test("fixture: a missing band, note or llms.txt sentence is reported, not crashed on", () => {
  assert.ok(adoptersProblems({ band: null, noteProduction: ["Org A", "Org C"], llmsProduction: ["Org A", "Org C"], table: TABLE })
    .some((p) => p.includes("lost its adopters band")));
  assert.ok(adoptersProblems({ band: ["Org A", "Org B", "Org C"], noteProduction: null, llmsProduction: ["Org A", "Org C"], table: TABLE })
    .some((p) => p.includes("adopters note no longer names its production adopters")));
  assert.ok(adoptersProblems({ band: ["Org A", "Org B", "Org C"], noteProduction: ["Org A", "Org C"], llmsProduction: null, table: TABLE })
    .some((p) => p.includes("llms.txt no longer names the production adopters")));
});

test("fixture: band drift is reported both ways, and a name absent from the table is not also reported as a tier mismatch", () => {
  const problems = adoptersProblems({ band: ["Org A", "Org B", "Org D"], noteProduction: ["Org A", "Org C", "Org D"], llmsProduction: ["Org A", "Org C"], table: TABLE });
  assert.ok(problems.includes("index.html's adopters band omits Org C (ADOPTERS.md lists it as Production)"), problems.join("\n"));
  assert.ok(problems.includes("index.html's adopters band lists Org D, which ADOPTERS.md no longer lists"), problems.join("\n"));
  // Org D is also claimed as production but absent from the table: the band
  // diff already reported it, so the production diff must not repeat it.
  assert.equal(problems.filter((p) => p.includes("Org D")).length, 1, problems.join("\n"));
});

test("fixture: production-set drift is reported for the note and llms.txt separately", () => {
  const problems = adoptersProblems({ band: ["Org A", "Org B", "Org C"], noteProduction: ["Org A", "Org B"], llmsProduction: ["Org A", "Org B"], table: TABLE });
  assert.ok(problems.includes("Org B is named as running Hive in production in the index.html adopters note but ADOPTERS.md lists it as Pre-production"), problems.join("\n"));
  assert.ok(problems.includes("Org C runs Hive in production per ADOPTERS.md but the index.html adopters note does not name it"), problems.join("\n"));
  assert.ok(problems.includes("Org B is named as running Hive in production in llms.txt's adopters sentence but ADOPTERS.md lists it as Pre-production"), problems.join("\n"));
  assert.ok(problems.includes("Org C runs Hive in production per ADOPTERS.md but llms.txt's adopters sentence does not name it"), problems.join("\n"));
});

test("fixture: a tier kept with its dated qualifier stays listed but is no longer production", () => {
  // ADOPTERS.md's "Adopter Tiers" section: a row whose deployment ended keeps
  // its tier with a dated qualifier. The band may keep the logo (the row is
  // still listed); the note and llms.txt must not keep claiming it runs Hive
  // in production, and it is not owed a mention the way a current
  // Production tier is.
  const table = {
    adopters: [
      { name: "Org A", maturity: "Production" },
      { name: "Org E", maturity: "Production", until: "2026-12-17" },
      { name: "Org B", maturity: "Pre-production" },
    ],
    problems: [],
  };
  assert.deepEqual(adoptersProblems({ band: ["Org A", "Org E", "Org B"], noteProduction: ["Org A"], llmsProduction: ["Org A"], table }), []);
  const problems = adoptersProblems({ band: ["Org A", "Org E", "Org B"], noteProduction: ["Org A", "Org E"], llmsProduction: ["Org A", "Org E"], table });
  assert.ok(problems.includes("Org E is named as running Hive in production in the index.html adopters note but ADOPTERS.md lists it as Production (until 2026-12-17)"), problems.join("\n"));
  assert.ok(problems.includes("Org E is named as running Hive in production in llms.txt's adopters sentence but ADOPTERS.md lists it as Production (until 2026-12-17)"), problems.join("\n"));
  assert.equal(problems.length, 2, problems.join("\n"));
});

test("fixture: an undefined surface is skipped, and table problems pass through", () => {
  const bandOnly = adoptersProblems({ band: ["Org A", "Org B", "Org D"], noteProduction: undefined, llmsProduction: undefined, table: TABLE });
  assert.ok(bandOnly.includes("index.html's adopters band omits Org C (ADOPTERS.md lists it as Production)"), bandOnly.join("\n"));
  assert.ok(!bandOnly.some((p) => p.includes("llms.txt")), bandOnly.join("\n"));
  assert.ok(adoptersProblems({ band: ["Org A"], noteProduction: undefined, llmsProduction: undefined, table: { adopters: [], problems: ["table problem"] } })
    .includes("table problem"));
});

const WIRED_YAML = `name: Link check

on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: "17 9 * * 1"
  workflow_dispatch:

jobs:
  links:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check links
        run: scripts/check-links.sh \${{ (github.event_name != 'schedule' && github.event_name != 'workflow_dispatch') && '--external-warn' || '' }}
      - name: Check the adopters band against hive's ADOPTERS.md
        run: node scripts/check-adopters.mjs \${{ (github.event_name != 'schedule' && github.event_name != 'workflow_dispatch') && '--warn' || '' }}
`;

const WIRED_STEP = "      - name: Check the adopters band against hive's ADOPTERS.md\n        run: node scripts/check-adopters.mjs \${{ (github.event_name != 'schedule' && github.event_name != 'workflow_dispatch') && '--warn' || '' }}\n";
const UNCONDITIONAL = "the check-adopters step does not pass --warn only outside schedule/workflow_dispatch, so either PRs hard-fail on out-of-band adopter changes or scheduled runs only warn";

test("fixture: a wired links job passes; a dropped step or a flag that stopped being conditional is reported", () => {
  assert.deepEqual(wiringProblems(WIRED_YAML), []);
  assert.deepEqual(wiringProblems("name: x\njobs:\n  test:\n"), ["links.yml has no links job to carry the check-adopters step"]);
  assert.deepEqual(wiringProblems(WIRED_YAML.replace(WIRED_STEP, "")),
    ["the links job does not run scripts/check-adopters.mjs: the adopters band can silently drift from hive's ADOPTERS.md (#499)"]);
  const flagGone = wiringProblems(WIRED_YAML.replace("node scripts/check-adopters.mjs \${{ (github.event_name != 'schedule' && github.event_name != 'workflow_dispatch') && '--warn' || '' }}", "node scripts/check-adopters.mjs"));
  assert.deepEqual(flagGone, [UNCONDITIONAL]);
  const alwaysOn = wiringProblems(WIRED_YAML.replace("'--warn' || ''", "'--warn' && ''"));
  assert.deepEqual(alwaysOn, [UNCONDITIONAL]);
  const noScheduleWords = wiringProblems(WIRED_YAML.replace("(github.event_name != 'schedule' && github.event_name != 'workflow_dispatch') && '--warn'", "github.event_name == 'push' && '--warn'"));
  assert.deepEqual(noScheduleWords, [UNCONDITIONAL]);
});

// --- CLI ----------------------------------------------------------------------

// An ADOPTERS.md-shaped table matching the committed site, so the pass case
// adapts to band edits instead of hand-copying the org names here too.
function derivedAdoptersMarkdown(indexHtml) {
  const band = bandAdopters(indexHtml);
  const production = noteProductionAdopters(indexHtml);
  assert.ok(Array.isArray(band) && band.length > 0, "index.html lost its adopters band");
  assert.ok(Array.isArray(production) && production.length > 0, "index.html's adopters note lost its production names");
  return [
    "# Adopters", "",
    "| Organization | Description | Maturity Level | Further Information |",
    "| --- | --- | --- | --- |",
    ...band.map((name) => `| ${name} | desc | ${production.includes(name) ? "Production" : "Pre-production"} | |`),
    "",
  ].join("\n");
}

async function withServer(body, statusCode = 200) {
  const server = createServer((req, res) => {
    res.statusCode = statusCode;
    res.setHeader("content-type", "text/plain");
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/ADOPTERS.md`, close: () => new Promise((resolve) => server.close(resolve)) };
}

// spawnSync would block this process's event loop, so withServer's server
// could never answer the child's fetch and every CLI test would hang until
// the job timeout (#537 review) — run the CLI asynchronously instead.
function runCli(url, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TOOL, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ADOPTERS_URL: url },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("CLI: passes against a table matching the committed site, and fails on drift in both directions", async () => {
  const matching = await withServer(derivedAdoptersMarkdown(INDEX_HTML));
  try {
    const ok = await runCli(matching.url);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /adopters: \d+ in ADOPTERS\.md \(\d+ production: /);

    // A new Production adopter merged into ADOPTERS.md without the site
    // following: the band, the note and llms.txt each drift.
    const added = derivedAdoptersMarkdown(INDEX_HTML).replace(/\n$/, "\n| Extra Org | desc | Production | |\n");
    const drifted = await withServer(added);
    try {
      const strict = await runCli(drifted.url);
      assert.equal(strict.status, 1, strict.stdout + strict.stderr);
      assert.match(strict.stdout, /::error::index\.html's adopters band omits Extra Org/);
      assert.match(strict.stdout, /::error::Extra Org runs Hive in production per ADOPTERS\.md but the index\.html adopters note does not name it/);
      assert.match(strict.stdout, /::error::Extra Org runs Hive in production per ADOPTERS\.md but llms\.txt's adopters sentence does not name it/);

      const warned = await runCli(drifted.url, "--warn");
      assert.equal(warned.status, 0, warned.stdout + warned.stderr);
      assert.match(warned.stdout, /::warning::index\.html's adopters band omits Extra Org/);
      assert.match(warned.stdout, /warning only \(--warn\)/);
    } finally {
      await drifted.close();
    }

    // A tier change in ADOPTERS.md: the note and llms.txt still claim production.
    const demotedOrg = noteProductionAdopters(INDEX_HTML)[0];
    const demotedBody = derivedAdoptersMarkdown(INDEX_HTML)
      .replace(`| ${demotedOrg} | desc | Production | |`, `| ${demotedOrg} | desc | Pre-production | |`);
    assert.notEqual(demotedBody, derivedAdoptersMarkdown(INDEX_HTML), `fixture must demote a production adopter (${demotedOrg})`);
    const demoted = await withServer(demotedBody);
    try {
      const strict = await runCli(demoted.url);
      assert.equal(strict.status, 1, strict.stdout + strict.stderr);
      const re = new RegExp(`::error::${demotedOrg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is named as running Hive in production in the (index\\.html adopters note|llms\\.txt's adopters sentence) but ADOPTERS\\.md lists it as Pre-production`);
      assert.match(strict.stdout, re);
      assert.match(strict.stdout, /the index\.html adopters note but ADOPTERS\.md lists it as Pre-production/);
      assert.match(strict.stdout, /llms\.txt's adopters sentence but ADOPTERS\.md lists it as Pre-production/);
    } finally {
      await demoted.close();
    }
  } finally {
    await matching.close();
  }
});

test("CLI: a fetch failure fails the strict run and only warns under --warn; unknown arguments are a usage error", async () => {
  const broken = await withServer("not found", 404);
  try {
    const strict = await runCli(broken.url);
    assert.equal(strict.status, 1, strict.stdout + strict.stderr);
    assert.match(strict.stdout, new RegExp(`::error::could not fetch ${broken.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(HTTP 404\\)`));
    assert.doesNotMatch(strict.stdout, /::error::(?!could not fetch)/, "a fetch failure must not also report the table as missing");

    const warned = await runCli(broken.url, "--warn");
    assert.equal(warned.status, 0, warned.stdout + warned.stderr);
    assert.match(warned.stdout, /::warning::could not fetch/);
  } finally {
    await broken.close();
  }
  // The argument check runs before any fetch, so this stays offline.
  const bogus = await runCli(ADOPTERS_URL, "--bogus");
  assert.equal(bogus.status, 2, bogus.stdout + bogus.stderr);
  assert.match(bogus.stderr, /unexpected argument/);
});

test("links.yml: the links job runs the check-adopters step with the warn-vs-fail split", () => {
  assert.deepEqual(wiringProblems(readFileSync(WORKFLOW, "utf8")), [],
    "the check-adopters wiring in .github/workflows/links.yml drifted; update the workflow or scripts/check-adopters.mjs's wiringProblems");
});

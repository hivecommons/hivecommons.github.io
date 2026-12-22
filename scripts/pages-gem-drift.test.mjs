#!/usr/bin/env node
// Self-test for scripts/pages-gem-drift.mjs, the gem-pin drift gate behind the
// weekly `gem-drift` job (#520): the build job's pinned `github-pages` install
// must keep matching the toolchain GitHub's Pages builder reports, or the CI
// build silently stops being "the way Pages does it". Fixtures cover reading
// the pin out of the build job's install line (pinned, quoted, flags
// reordered, unpinned, absent), each drift verdict (pin matches the Pages
// toolchain, pin behind or ahead of it, no pin left to read, a Pages versions
// payload that stopped carrying the `github-pages` entry), the wiring of the
// job into links.yml, and the CLI end to end against a local server standing
// in for GitHub's published Pages versions. Zero dependencies.
// Usage: node --test scripts/pages-gem-drift.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { driftProblems, pinnedGemVersion, wiringProblems } from "./pages-gem-drift.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const TOOL = join(HERE, "pages-gem-drift.mjs");
const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");

test("fixture: the pin is read from the build job's install line, in every shape it can take", () => {
  const at = (run) => `name: Link check\n\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n          ${run}\n`;
  assert.equal(pinnedGemVersion(at("gem install github-pages --version 232 --no-document")), "232");
  assert.equal(pinnedGemVersion(at('gem install github-pages --version "232" --no-document')), "232");
  // The pin must be found wherever --version sits on the install line.
  assert.equal(pinnedGemVersion(at("gem install --version 232 github-pages")), "232");
  // A single-line run: carries the same install.
  assert.equal(pinnedGemVersion("name: x\njobs:\n  build:\n    steps:\n      - run: gem install github-pages --version 232 --no-document\n"), "232");
  // Other gems on their own install lines do not satisfy the reader.
  assert.equal(pinnedGemVersion(at("gem install jekyll\ngem install github-pages --version 232 --no-document")), "232");
  assert.equal(pinnedGemVersion(at("gem install github-pages-health-check --version 1.18.2")), null, "a differently-named gem is not the github-pages metagem");
  assert.equal(pinnedGemVersion(at("gem install github-pages --no-document")), null, "an unpinned install has no pin to read");
  assert.equal(pinnedGemVersion("name: x\njobs:\n  build:\n    steps:\n      - run: jekyll build\n"), null, "no install line at all");
});

test("fixture: matching versions pass; drift in either direction, a missing pin and a reshaped payload are reported", () => {
  assert.deepEqual(driftProblems({ pinned: "232", live: "232" }), []);
  // The payload's entry is a string today; a number must not fake drift.
  assert.deepEqual(driftProblems({ pinned: "232", live: 232 }), []);
  assert.deepEqual(driftProblems({ pinned: "232", live: "233" }),
    ["the build job pins github-pages 232 while GitHub's Pages builder reports 233: bump the --version pin in .github/workflows/links.yml so the CI build keeps matching the deployed toolchain"]);
  // The pin ahead of Pages (rubygems ships a release before Pages picks it
  // up) is the same divergence, just the other way.
  assert.deepEqual(driftProblems({ pinned: "233", live: "232" }),
    ["the build job pins github-pages 233 while GitHub's Pages builder reports 232: bump the --version pin in .github/workflows/links.yml so the CI build keeps matching the deployed toolchain"]);
  assert.deepEqual(driftProblems({ pinned: null, live: "232" }),
    ["links.yml's build job carries no `gem install github-pages --version <x>` pin the drift gate can read — an unpinned install floats with rubygems.org at run time (#520)"]);
  assert.deepEqual(driftProblems({ pinned: "232", live: null }),
    ["the Pages versions payload carries no `github-pages` entry: GitHub changed its shape, so teach scripts/pages-gem-drift.mjs the new one (looked at https://pages.github.com/versions.json)"]);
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
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - run: |
          gem install github-pages --version 232 --no-document
          jekyll build

  gem-drift:
    if: github.event_name == 'workflow_dispatch' || (github.event_name == 'schedule' && github.event.schedule == '17 9 * * 1')
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check the pinned github-pages gem matches the Pages toolchain
        run: node scripts/pages-gem-drift.mjs
`;

test("fixture: a wired gem-drift job over a pinned build passes; each dropped piece is reported", () => {
  assert.deepEqual(wiringProblems(WIRED_YAML), []);
  assert.deepEqual(wiringProblems("name: x\njobs:\n  build:\n"), ["links.yml has no gem-drift job to carry the pages-gem-drift step"]);
  const noStep = wiringProblems(WIRED_YAML.replace("        run: node scripts/pages-gem-drift.mjs\n", "        run: echo ok\n"));
  assert.deepEqual(noStep, ["the gem-drift job does not run scripts/pages-gem-drift.mjs: a Pages toolchain upgrade would silently diverge the CI build from production (#520)"], noStep.join("\n"));
  const onPrs = wiringProblems(WIRED_YAML.replace("    if: github.event_name == 'workflow_dispatch' || (github.event_name == 'schedule' && github.event.schedule == '17 9 * * 1')\n", ""));
  assert.deepEqual(onPrs, ["the gem-drift job must carry an `if:` selecting the weekly schedule / manual dispatch — drift must not fail a contributor's PR or push run"], onPrs.join("\n"));
  const unpinned = wiringProblems(WIRED_YAML.replace("gem install github-pages --version 232 --no-document", "gem install github-pages --no-document"));
  assert.deepEqual(unpinned, ["the build job carries no pinned github-pages install for scripts/pages-gem-drift.mjs to read"], unpinned.join("\n"));
});

test("CLI: reads the pin from links.yml and the versions from the payload URL", async () => {
  // A local server standing in for pages.github.com, serving whatever JSON
  // the case needs (or an error); the CLI is pointed at it through
  // PAGES_VERSIONS_URL, the override the real endpoint never needs.
  const realYaml = readFileSync(WORKFLOW, "utf8");
  const realPin = pinnedGemVersion(realYaml);
  assert.match(realPin ?? "", /^\d+(\.\d+)*$/, "links.yml must pin the github-pages gem for the drift CLI to have something to compare");
  const servers = [];
  const serve = (payload) => new Promise((resolveServe) => {
    const server = createServer((req, res) => {
      if (typeof payload === "number") {
        res.writeHead(payload, { "content-type": "text/plain" });
        res.end("no");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    });
    servers.push(server);
    server.listen(0, "127.0.0.1", () => resolveServe(server));
  });
  const url = (server) => `http://127.0.0.1:${server.address().port}/versions.json`;
  // spawn (not spawnSync): a synchronous spawn would block this process's
  // event loop, and with it the very server the CLI is fetching.
  const run = (server) => new Promise((resolveRun) => {
    const child = spawn(process.execPath, [TOOL], { env: { ...process.env, PAGES_VERSIONS_URL: url(server) } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (status) => resolveRun({ status, stdout, stderr }));
    child.on("error", (error) => resolveRun({ status: null, stdout, stderr: String(error) }));
  });
  try {
    const match = await serve({ "github-pages": realPin });
    const ok = await run(match);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, new RegExp(`github-pages pin ${realPin}; Pages toolchain reports ${realPin}`));

    const behind = await serve({ "github-pages": String(Number(realPin) + 1) });
    const drifted = await run(behind);
    assert.equal(drifted.status, 1, drifted.stdout + drifted.stderr);
    assert.match(drifted.stdout, /::error::the build job pins github-pages \d+ while GitHub's Pages builder reports \d+/);

    const reshaped = await serve({ jekyll: "3.10.0" });
    const missing = await run(reshaped);
    assert.equal(missing.status, 1, missing.stdout + missing.stderr);
    assert.match(missing.stdout, /::error::the Pages versions payload carries no `github-pages` entry/);

    const down = await serve(500);
    const unreachable = await run(down);
    assert.equal(unreachable.status, 2, unreachable.stdout + unreachable.stderr);
    assert.match(unreachable.stderr, /::error::could not read the Pages toolchain versions/);
  } finally {
    // Close every server the cases started, also on an assertion failure.
    for (const server of servers) server.close();
  }
});

test("links.yml: the gem-drift job runs the gate over a pinned build install", () => {
  assert.deepEqual(wiringProblems(readFileSync(WORKFLOW, "utf8")), [],
    "the pages-gem-drift wiring in .github/workflows/links.yml drifted; update the workflow or scripts/pages-gem-drift.mjs's wiringProblems");
});

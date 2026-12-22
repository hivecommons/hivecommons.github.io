#!/usr/bin/env node
// Self-test for scripts/release-currency.mjs, the release-currency step the
// `links` job runs after the link check (#495, the durable fix #376 deferred
// until the drift recurred a third time): the homepage project cards and
// llms.txt pin "latest release" versions by hand, and nothing compared them
// with the project's actual latest release, so the site advertised a stale
// version three times (#334, #376, #495). Fixtures cover each parser branch
// (version-tagged vs word-tagged cards, GitHub vs non-GitHub links, missing
// #projects section, claim bullets with and without the phrase), each
// currency verdict (current, stale, unreadable latest release, vacuous), the
// wiring of the step into links.yml, and the CLI end to end against a fake
// `gh` on PATH. Zero dependencies.
// Usage: node --test scripts/release-currency.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { cardPins, currencyProblems, llmsClaims, repoFromUrl, wiringProblems } from "./release-currency.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const TOOL = join(HERE, "release-currency.mjs");
const WORKFLOW = join(ROOT, ".github", "workflows", "links.yml");
const INDEX_HTML = readFileSync(join(ROOT, "index.html"), "utf8");
const LLMS_TXT = readFileSync(join(ROOT, "llms.txt"), "utf8");

// --- fixtures ---------------------------------------------------------------

test("fixture: repoFromUrl reads org/repo off a GitHub URL and rejects everything else", () => {
  assert.equal(repoFromUrl("https://github.com/hivecommons/crux"), "hivecommons/crux");
  assert.equal(repoFromUrl("https://github.com/hivecommons/crux/tree/main"), "hivecommons/crux");
  assert.equal(repoFromUrl("https://docs.hivecommons.dev/docs/crux"), null);
  assert.equal(repoFromUrl("https://github.com/hivecommons"), null);
  assert.equal(repoFromUrl(undefined), null);
});

const PROJECTS_HTML = `
<section class="band band-alt" id="projects">
  <h2>The project family</h2>
  <ul class="track" data-car-track>
    <li class="slide" data-slide>
      <div class="card">
        <h3>Hive <span class="tag">flagship</span></h3>
        <div class="card-actions"><a class="card-link" href="https://github.com/hivecommons/hive">Source</a></div>
      </div>
    </li>
    <li class="slide" data-slide>
      <div class="card">
        <h3>Crux <span class="tag tag-new">v0.5.0</span></h3>
        <div class="card-actions">
          <a class="btn btn-primary btn-sm" href="https://docs.hivecommons.dev/docs/crux">Get started →</a>
          <a class="card-link" href="https://github.com/hivecommons/crux">Source</a>
        </div>
      </div>
    </li>
    <li class="slide" data-slide>
      <a class="card" href="https://github.com/hivecommons/buzzsaw">
        <h3>buzzsaw <span class="tag tag-new">v0.4.0</span></h3>
      </a>
    </li>
    <li class="slide" data-slide>
      <a class="card" href="https://spektacular.dev">
        <h3>Spektacular <span class="tag tag-new">Spek for short</span></h3>
      </a>
    </li>
    <li class="slide" data-slide>
      <a class="card" href="https://versioned.example">
        <h3>orphan <span class="tag tag-new">v9.9.9</span></h3>
      </a>
    </li>
    <li class="slide" data-slide><div class="card"><p>no heading, not a project</p></div></li>
  </ul>
</section>
<ul><li class="slide" data-slide><a class="card" href="https://github.com/hivecommons/other"><h3>Other carousel <span class="tag">v1.0.0</span></h3></a></li></ul>`;

test("fixture: cardPins reads every version-tagged card with a GitHub link, whatever the link's place in the card", () => {
  assert.deepEqual(cardPins(PROJECTS_HTML), [
    { name: "Crux", repo: "hivecommons/crux", version: "v0.5.0" },
    { name: "buzzsaw", repo: "hivecommons/buzzsaw", version: "v0.4.0" },
  ]);
  // A word badge makes no release claim; a version badge with no GitHub link
  // names no repo to query; a slide without an <h3> is not a project card.
});

test("fixture: without a #projects section (or its enclosing <section>...</section>) the whole document is scanned, not nothing", () => {
  const expected = [
    { name: "Crux", repo: "hivecommons/crux", version: "v0.5.0" },
    { name: "buzzsaw", repo: "hivecommons/buzzsaw", version: "v0.4.0" },
    { name: "Other carousel", repo: "hivecommons/other", version: "v1.0.0" },
  ];
  assert.deepEqual(cardPins(PROJECTS_HTML.replace('id="projects"', 'id="family"')), expected, "no #projects id: the carousel scan must not go vacuous");
  assert.deepEqual(cardPins(PROJECTS_HTML.replace("<section", "<div")), expected, "no <section> opens before the id");
  assert.deepEqual(cardPins(PROJECTS_HTML.replace("</section>", "</div>")), expected, "no </section> closes after the id");
  assert.deepEqual(cardPins("<p>no carousels here</p>"), []);
});

const FIXTURE_LLMS = `# Hive Commons

## Projects

- [Hive](https://github.com/hivecommons/hive): control layer. Docs: https://docs.hivecommons.dev
- [Crux](https://github.com/hivecommons/crux): starts agent CLIs. Latest release v0.5.0 (early software). Docs: https://docs.hivecommons.dev/docs/crux
- [Spektacular (Spek)](https://spektacular.dev): spec-driven development.
- [buzzsaw](https://github.com/hivecommons/buzzsaw): CI maximizer. Latest release v0.4.0.
- [Pinned (alias)](https://github.com/hivecommons/pinned): a pinned project. Latest release v1.2.3.
- [nowhere](https://versioned.example): Latest release v2.0.0.

## Community

- [Mailing list](https://hivecommons.dev/join)
`;

test("fixture: llmsClaims reads every 'Latest release' bullet pointing at GitHub, stripping the name's alias", () => {
  assert.deepEqual(llmsClaims(FIXTURE_LLMS), [
    { name: "Crux", repo: "hivecommons/crux", version: "v0.5.0" },
    { name: "buzzsaw", repo: "hivecommons/buzzsaw", version: "v0.4.0" },
    { name: "Pinned", repo: "hivecommons/pinned", version: "v1.2.3" },
  ]);
  assert.deepEqual(llmsClaims("# nothing claimable\n"), []);
});

test("fixture: currencyProblems reports stale and unreadable pins, stays quiet on current ones, and refuses to pass vacuously", () => {
  const pins = [{ name: "Crux", repo: "hivecommons/crux", version: "v0.5.0" }];
  const claims = [{ name: "Crux", repo: "hivecommons/crux", version: "v0.5.0" }];
  assert.deepEqual(currencyProblems({ pins, claims, latest: { "hivecommons/crux": { tag_name: "v0.5.0" } } }), [], "a pin matching the latest release is current");
  assert.deepEqual(currencyProblems({ pins: [], claims, latest: { "hivecommons/crux": { tag_name: "v0.5.0" } } }), [], "one surface alone is still checkable");
  assert.deepEqual(
    currencyProblems({ pins, claims: [], latest: {} }),
    [
      "the index.html card for Crux pins v0.5.0 but no latest release of hivecommons/crux could be read: the repository has none on record, or the API call failed",
    ],
    "a pin whose latest release cannot be read is reported, not skipped",
  );
  const stale = currencyProblems({
    pins,
    claims: [{ name: "Crux", repo: "hivecommons/crux", version: "v0.4.0" }],
    latest: { "hivecommons/crux": { tag_name: "v0.5.0" } },
  });
  assert.deepEqual(stale, [
    "the llms.txt for Crux pins v0.4.0 but hivecommons/crux's latest release is v0.5.0 — bump the pin on both surfaces, or drop the version claim",
  ], stale.join("\n"));
  assert.deepEqual(
    currencyProblems({ pins: [], claims: [], latest: {} }),
    ["no version pins found on the index.html project cards or in llms.txt — this gate has nothing to check; if the pin markup changed, teach scripts/release-currency.mjs its new shape"],
  );
});

const WIRED_YAML = `name: Link check

on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: "17 9 * * 1"

jobs:
  links:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@0123456789012345678901234567890123456789 # v7.0.1
        with:
          persist-credentials: false
      - name: Check links
        run: scripts/check-links.sh \${{ (github.event_name != 'schedule' && github.event_name != 'workflow_dispatch') && '--external-warn' || '' }}
      - name: Check release-version currency
        env:
          GH_TOKEN: \${{ github.token }}
        run: node scripts/release-currency.mjs \${{ (github.event_name != 'schedule' && github.event_name != 'workflow_dispatch') && '--warn' || '' }}
`;

test("fixture: a wired links job passes; a dropped step, unconditional or inverted flag, or missing token is reported", () => {
  assert.deepEqual(wiringProblems(WIRED_YAML), []);
  assert.deepEqual(wiringProblems("name: x\njobs:\n  test:\n"), ["links.yml has no links job to carry the release-currency step"]);
  const noStep = wiringProblems(WIRED_YAML.replace("      - name: Check release-version currency\n        env:\n          GH_TOKEN: \${{ github.token }}\n        run: node scripts/release-currency.mjs \${{ (github.event_name != 'schedule' && github.event_name != 'workflow_dispatch') && '--warn' || '' }}\n", ""));
  assert.deepEqual(noStep, [
    "the links job does not run scripts/release-currency.mjs: hand-maintained release pins drift silently (#495)",
    "the release-currency step does not pass GH_TOKEN: ${{ github.token }}, so its gh calls cannot authenticate",
  ]);
  const noFlag = wiringProblems(WIRED_YAML.replace(/\$\{\{[^}]*\}\}\n$/, "--warn\n"));
  assert.ok(noFlag.includes("the release-currency step does not pass --warn conditionally on schedule/workflow_dispatch (the #403/#404 warn-vs-fail split)"), noFlag.join("\n"));
  assert.ok(noFlag.includes("the release-currency step must pass --warn only outside schedule/dispatch runs (`&& '--warn' || ''`), so the weekly run fails on drift"), noFlag.join("\n"));
  const inverted = wiringProblems(WIRED_YAML.replace("&& '--warn' || ''", "&& '' || '--warn'"));
  assert.deepEqual(inverted, ["the release-currency step must pass --warn only outside schedule/dispatch runs (`&& '--warn' || ''`), so the weekly run fails on drift"]);
  const noToken = wiringProblems(WIRED_YAML.replace("GH_TOKEN: \${{ github.token }}", "GH_TOKEN: hardcoded"));
  assert.deepEqual(noToken, ["the release-currency step does not pass GH_TOKEN: ${{ github.token }}, so its gh calls cannot authenticate"]);
});

// --- CLI end to end against a fake gh ----------------------------------------

test("CLI: reads the committed pins, asks gh per repo, and exits 0 only while every pin is current", () => {
  const bin = mkdtempSync(join(tmpdir(), "release-currency-"));
  try {
    // Fake `gh api repos/<owner>/<repo>/releases/latest`: the tag FAKE_TAGS
    // gives for that repo, or a 404-style failure when it names none.
    writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$2" in
  repos/*/releases/latest)
    repo=\${2#repos/}
    repo=\${repo%/releases/latest}
    tag=$(printf '%s\\n' "$FAKE_TAGS" | sed -n "s|.*\\"$repo\\"[[:space:]]*:[[:space:]]*\\"\\([^\\"]*\\)\\".*|\\1|p")
    if [ -n "$tag" ]; then
      printf '{"tag_name":"%s"}\\n' "$tag"
    else
      echo "gh: Not Found" >&2
      exit 1
    fi ;;
  *) echo "unexpected gh call: $*" >&2; exit 3 ;;
esac
`);
    chmodSync(join(bin, "gh"), 0o755);
    // The tags the API reports are derived from the committed pins, so the
    // green case stays green whenever a pin is legitimately bumped.
    const entries = [...cardPins(INDEX_HTML), ...llmsClaims(LLMS_TXT)];
    assert.ok(entries.length > 0, "the committed tree carries no pins for the CLI fixture to lean on");
    const current = JSON.stringify(Object.fromEntries(entries.map((e) => [e.repo, e.version])));
    const stale = JSON.stringify(Object.fromEntries(entries.map((e) => [e.repo, "v9.9.9"])));
    const run = (env) => spawnSync(process.execPath, [TOOL], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, ...env },
    });

    const ok = run({ FAKE_TAGS: current });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.ok(!ok.stdout.includes("::error::"), ok.stdout);
    assert.match(ok.stdout, /pins v\d+\.\d+\.\d+; latest release on record v\d+\.\d+\.\d+/);

    const drifted = run({ FAKE_TAGS: stale });
    assert.equal(drifted.status, 1, drifted.stdout + drifted.stderr);
    assert.match(drifted.stdout, /::error::the (index\.html card|llms\.txt) for .+? pins v\d+\.\d+\.\d+ but \S+'s latest release is v9\.9\.9/);

    // --warn is a CLI argument, so it goes on the command line, not in env.
    const warnedRun = spawnSync(process.execPath, [TOOL, "--warn"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, FAKE_TAGS: stale },
    });
    assert.equal(warnedRun.status, 0, warnedRun.stdout + warnedRun.stderr);
    assert.match(warnedRun.stdout, /::warning::the (index\.html card|llms\.txt) for .+? pins v\d+\.\d+\.\d+/);

    const unreadable = run({ FAKE_TAGS: "{}" });
    assert.equal(unreadable.status, 1, unreadable.stdout + unreadable.stderr);
    assert.match(unreadable.stdout, /::error::.*but no latest release of \S+ could be read/);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

// --- live checks over the committed tree ------------------------------------

test("the committed index.html and llms.txt still carry version pins this gate reads, mirroring each other", () => {
  const pins = cardPins(INDEX_HTML);
  const claims = llmsClaims(LLMS_TXT);
  assert.ok(pins.length > 0, "no version pins found in the index.html project cards — the release-currency gate would be vacuous");
  assert.ok(claims.length > 0, "no 'Latest release' claims found in llms.txt — the release-currency gate would be vacuous");
  for (const p of pins) {
    const claim = claims.find((c) => c.repo === p.repo);
    assert.ok(claim, `llms.txt has no 'Latest release' claim for ${p.repo} (${p.name}) — mirror the card's pin`);
    assert.equal(claim.version, p.version, `the ${p.name} pin is v${p.version} on its card but v${claim.version} in llms.txt — keep the surfaces equal`);
  }
  for (const c of claims) {
    const pin = pins.find((p) => p.repo === c.repo);
    assert.ok(pin, `the index.html project cards carry no version tag for ${c.repo} (${c.name}) — mirror the llms.txt claim`);
  }
});

test("links.yml: the links job runs the release-currency step with the warn/fail split and token it needs", () => {
  assert.deepEqual(wiringProblems(readFileSync(WORKFLOW, "utf8")), [],
    "the release-currency wiring in .github/workflows/links.yml drifted; update the workflow or scripts/release-currency.mjs's wiringProblems");
});

// Fixture tests for the rendered-viewport layout gate. The gate's decision
// logic — which pages and widths to render, what counts as overflow, what
// counts as the carousel reaching its last slides, what to report — is pure
// and driven here against a fake driver; driving a real Chromium through the
// same interface is CI's `viewport` job (see README.md, Checks). Zero
// dependencies.
// Usage: node --test scripts/viewport-layout.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT } from "./html-pages.mjs";
import { CAROUSEL, PAGES, VIEWPORTS, carouselProblems, overflowProblems, runGate } from "./viewport-layout.mjs";

// A driver whose scripted combinations (keyed "page@viewportName") report the
// given geometry; unscripted combinations are clean. It records what it opened,
// which combinations were asked for carousel reach, and which handles closed.
function fakeDriver(scripted = {}) {
  const opened = [];
  const carouselAsked = [];
  const closed = [];
  return {
    opened,
    carouselAsked,
    closed,
    async openPage(page, viewport) {
      const key = `${page}@${viewport.name}`;
      opened.push(key);
      const behaviour = scripted[key] ?? {};
      return {
        async overflowMetrics() {
          return behaviour.overflow ?? { scrollWidth: viewport.width, clientWidth: viewport.width };
        },
        async carouselReach() {
          carouselAsked.push(key);
          return (
            behaviour.carousel ?? {
              scrollable: true,
              slideCount: 9,
              current: 8,
              scrollLeft: 2208,
              maxScrollLeft: 2208,
            }
          );
        },
        async close() {
          closed.push(key);
        },
      };
    },
  };
}

test("overflowProblems: a document wider than its viewport is the #364 shape; 1px of rounding is tolerated", () => {
  const viewport = VIEWPORTS[0];
  assert.deepEqual(overflowProblems("index.html", viewport, { scrollWidth: 320, clientWidth: 320 }), []);
  assert.deepEqual(overflowProblems("index.html", viewport, { scrollWidth: 321, clientWidth: 320 }), []);
  const problems = overflowProblems("index.html", viewport, { scrollWidth: 348, clientWidth: 320 });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /index\.html at a 320px viewport: the document is 348px wide but the viewport only 320px/);
});

test("carouselProblems: a track that cannot reach its last slides is the #408 shape; a non-scrolling track has nothing to reach", () => {
  const viewport = VIEWPORTS[2];
  const clean = { scrollable: true, slideCount: 9, current: 8, scrollLeft: 2208, maxScrollLeft: 2208 };
  assert.deepEqual(carouselProblems("index.html", viewport, clean), []);
  assert.deepEqual(carouselProblems("index.html", viewport, { ...clean, scrollable: false }), []);
  const stuck = carouselProblems("index.html", viewport, { ...clean, current: 6 });
  assert.equal(stuck.length, 1);
  assert.match(stuck[0], /after clicking Next through every slide the current slide is 6, never the last \(8\)/);
  const short = carouselProblems("index.html", viewport, { ...clean, scrollLeft: 1920 });
  assert.equal(short.length, 1);
  assert.match(short[0], /stopped at 1920px of its 2208px maximum scroll/);
  // A carousel whose script never booted marks no slide current at all.
  assert.match(carouselProblems("index.html", viewport, { ...clean, current: -1 })[0], /current slide is -1, never the last \(8\)/);
  assert.equal(carouselProblems("index.html", viewport, { ...clean, current: 6, scrollLeft: 1920 }).length, 2);
});

test("runGate: renders every page at every viewport, closes every handle and reports nothing when clean", async () => {
  const driver = fakeDriver();
  assert.deepEqual(await runGate(driver), []);
  assert.deepEqual(driver.opened, PAGES.flatMap((page) => VIEWPORTS.map((viewport) => `${page}@${viewport.name}`)));
  assert.deepEqual(driver.closed, driver.opened);
});

test("runGate: the carousel is asserted only on its page, and only at the widths its track scrolls", async () => {
  const driver = fakeDriver();
  await runGate(driver);
  assert.deepEqual(driver.carouselAsked, [`${CAROUSEL.page}@tablet`, `${CAROUSEL.page}@desktop`]);
});

test("runGate: scripted regressions are reported per page and viewport, in matrix order", async () => {
  const driver = fakeDriver({
    "stories/index.html@mobile": { overflow: { scrollWidth: 400, clientWidth: 320 } },
    "index.html@desktop": { carousel: { scrollable: true, slideCount: 9, current: 6, scrollLeft: 1920, maxScrollLeft: 2208 } },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 3);
  assert.match(problems[0], /^index\.html at a 1280px viewport: .* never the last/);
  assert.match(problems[1], /^index\.html at a 1280px viewport: .* maximum scroll/);
  assert.match(problems[2], /^stories\/index\.html at a 320px viewport: the document is 400px wide/);
});

test("runGate: the page, viewport and carousel matrices are configurable", async () => {
  const driver = fakeDriver();
  assert.deepEqual(await runGate(driver, { pages: ["a.html"], viewports: [{ name: "tiny", width: 240 }] }), []);
  assert.deepEqual(driver.opened, ["a.html@tiny"]);
  assert.deepEqual(driver.carouselAsked, [], "a page outside the carousel config is not asked for carousel reach");
  const narrowed = fakeDriver();
  assert.deepEqual(
    await runGate(narrowed, { pages: ["index.html"], viewports: [{ name: "tablet", width: 768 }], carousel: { ...CAROUSEL, viewportNames: ["tablet"] } }),
    [],
  );
  assert.deepEqual(narrowed.carouselAsked, ["index.html@tablet"]);
});

test("runGate: a page that cannot be measured fails the run, and its handle is still closed", async () => {
  const closed = [];
  const driver = {
    async openPage() {
      return {
        async overflowMetrics() {
          throw new Error("net::ERR_CONNECTION_REFUSED at 320px");
        },
        async carouselReach() {
          throw new Error("not reached");
        },
        async close() {
          closed.push(true);
        },
      };
    },
  };
  await assert.rejects(runGate(driver), /ERR_CONNECTION_REFUSED/);
  assert.deepEqual(closed, [true]);
});

test("live tree: the gate renders committed pages and queries the carousel selectors the markup carries", () => {
  for (const page of PAGES) {
    assert.ok(existsSync(join(ROOT, page)), `${page} is not committed`);
  }
  const index = readFileSync(join(ROOT, "index.html"), "utf8");
  for (const selector of [CAROUSEL.root, CAROUSEL.track, CAROUSEL.slide, CAROUSEL.next]) {
    assert.ok(index.includes(selector.slice(1, -1)), `index.html no longer carries ${selector}`);
  }
  assert.ok(index.includes(`classList.toggle('${CAROUSEL.currentClass}'`), "the projects script no longer marks its current slide");
  assert.ok(PAGES.includes(CAROUSEL.page), "the carousel page must be one the gate renders");
});

test("live tree: the width matrix keeps the widths the seeded regressions shipped on", () => {
  assert.ok(VIEWPORTS.some(({ width }) => width === 320), "320px is the viewport the #364 hero clip shipped on");
  const widths = VIEWPORTS.map((viewport) => viewport.width);
  assert.deepEqual([...widths].sort((a, b) => a - b), widths, "viewports must be ordered narrowest first");
  for (const name of CAROUSEL.viewportNames) {
    assert.ok(VIEWPORTS.some((viewport) => viewport.name === name), `CAROUSEL names viewport "${name}" but VIEWPORTS does not`);
  }
});

test("CLI without Playwright installed prints the install hint and fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "viewport-layout-"));
  try {
    // A copy, so the spawned process (which inherits NODE_V8_COVERAGE from the
    // suite) reports its coverage against the copy, not against scripts/ —
    // the same trick update-csp-hashes.test.mjs uses.
    const copy = join(dir, "viewport-layout.mjs");
    copyFileSync(join(ROOT, "scripts", "viewport-layout.mjs"), copy);
    const result = spawnSync(process.execPath, [copy], { encoding: "utf8" });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /playwright/);
    assert.match(result.stderr, /npm install --no-save playwright/);
    assert.match(result.stderr, /npx playwright install chromium/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

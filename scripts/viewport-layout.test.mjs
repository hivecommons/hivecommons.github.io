// Fixture tests for the rendered-viewport layout gate. The gate's decision
// logic — which pages and widths to render, what counts as overflow, what
// counts as the carousel reaching its last slides, what counts as the
// Share-your-story dialog opening, validating and prefilling, what counts as
// a browser runtime error and which of those the hermetic harness itself
// causes, what to report — is pure and driven here against a fake driver and
// a fake tab; driving a real Chromium through the same interface is CI's
// `viewport` job (see README.md, Checks).
// Zero dependencies.
// Usage: node --test scripts/viewport-layout.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT } from "./html-pages.mjs";
import { CAROUSEL, PAGES, PROJECT_SITE_PREFIXES, STORY_DIALOG, VIEWPORTS, attachRuntimeErrorCollectors, carouselProblems, dialogProblems, overflowProblems, pinnedPlaywrightVersion, runGate, runtimeErrorProblems } from "./viewport-layout.mjs";

// The prefilled issue URL a clean dialog flow reports, built from the same
// contract config the gate asserts (template, title, field values).
function prefilledIssueUrl(dialog = STORY_DIALOG) {
  const params = new URLSearchParams();
  params.set("template", dialog.template);
  params.set("title", `${dialog.titlePrefix}${dialog.values.name} on ${dialog.values.project}`);
  for (const [field, value] of Object.entries(dialog.values)) params.set(field, value);
  return `${dialog.issueOrigin}?${params.toString()}`;
}

// A clean dialog flow: every selector present, dialog open at a real size,
// validation state shown, prefilled issue opened.
function cleanDialogFlow(over = {}) {
  return {
    missing: [],
    opened: true,
    box: { width: 512, height: 480 },
    invalidMarked: true,
    errorText: STORY_DIALOG.validationMessage,
    errorBox: { width: 180, height: 14 },
    issueUrl: prefilledIssueUrl(),
    ...over,
  };
}

// A driver whose scripted combinations (keyed "page@viewportName") report the
// given geometry; unscripted combinations are clean. It records what it opened,
// which combinations were asked for carousel reach and the story dialog flow,
// and which handles closed.
function fakeDriver(scripted = {}) {
  const opened = [];
  const carouselAsked = [];
  const dialogAsked = [];
  const closed = [];
  return {
    opened,
    carouselAsked,
    dialogAsked,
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
        async dialogFlow() {
          dialogAsked.push(key);
          return behaviour.dialog ?? cleanDialogFlow();
        },
        async runtimeErrors() {
          return behaviour.runtimeErrors ?? [];
        },
        async close() {
          closed.push(key);
        },
      };
    },
  };
}

// A tab with just enough of a Playwright Page's event surface for the
// runtime-error collectors to attach to, driven by hand with the events a
// real browser reports for a page.
function fakeTab() {
  const listeners = new Map();
  return {
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    emit(event, argument) {
      // An event nothing subscribed to is a harness mistake, so fail loudly.
      for (const listener of listeners.get(event)) listener(argument);
    },
  };
}

// A Chromium console message: `type()` is "error" for a failed subresource or
// a page's own console.error, and `location()` carries the URL the message is
// about (the resource that failed, or the script that logged).
function consoleMessage({ type = "error", url = "", text = "" }) {
  return { type: () => type, location: () => (url ? { url } : {}), text: () => text };
}

test("overflowProblems: a document wider than its viewport is the #364 shape; 1px of rounding is tolerated", () => {
  const viewport = VIEWPORTS[0];
  assert.deepEqual(overflowProblems("index.html", viewport, { scrollWidth: 320, clientWidth: 320 }), []);
  assert.deepEqual(overflowProblems("index.html", viewport, { scrollWidth: 321, clientWidth: 320 }), []);
  const problems = overflowProblems("index.html", viewport, { scrollWidth: 348, clientWidth: 320 });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /index\.html at a 320px viewport: the document is 348px wide but the viewport only 320px/);
});

test("runtimeErrorProblems: every collected browser runtime error is one problem naming the page, viewport and message", () => {
  const viewport = VIEWPORTS[0];
  assert.deepEqual(runtimeErrorProblems("index.html", viewport, []), []);
  assert.deepEqual(runtimeErrorProblems("index.html", viewport, undefined), [], "a driver that collects nothing reports nothing");
  const problems = runtimeErrorProblems("index.html", viewport, [
    "uncaught exception: TypeError: Cannot read properties of null (reading 'addEventListener')",
    "console error from http://127.0.0.1:49152/missing.png: Failed to load resource: the server responded with a status of 404 (Not Found)",
  ]);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^index\.html at a 320px viewport: browser runtime error — uncaught exception: TypeError: Cannot read properties of null/);
  assert.match(problems[1], /^index\.html at a 320px viewport: browser runtime error — console error from http:\/\/127\.0\.0\.1:49152\/missing\.png: Failed to load resource/);
});

test("attachRuntimeErrorCollectors: an uncaught page-script exception and a 404'd same-origin subresource are collected; the harness's own noise is not", () => {
  const origin = "http://127.0.0.1:49152";
  const tab = fakeTab();
  const runtimeErrors = attachRuntimeErrorCollectors(tab, origin);
  // What a real browser reports for a page whose inline script throws and
  // that references a missing local asset — the two failures no metric or
  // scripted flow sees (#449).
  tab.emit("pageerror", new Error("TypeError: Cannot read properties of null (reading 'addEventListener')"));
  tab.emit("console", consoleMessage({ url: `${origin}/assets/missing.png`, text: "Failed to load resource: the server responded with a status of 404 (Not Found)" }));
  // Harness noise, never collected: the run aborts off-site requests (the
  // story avatars, the embedded videos) and Chromium logs each abort as an
  // error-level message.
  tab.emit("console", consoleMessage({ type: "log", url: `${origin}/`, text: "a log message is not an error" }));
  tab.emit("console", consoleMessage({ url: "https://www.youtube-nocookie.com/embed/bUhCBYi4dys", text: "Failed to load resource: net::ERR_FAILED" }));
  tab.emit("console", consoleMessage({ url: "https://github.com/hanthor.png?size=96", text: "Failed to load resource: net::ERR_FAILED" }));
  // ...and the local server cannot serve the sibling project sites the live
  // domain fronts (the software-factory iframe in index.html is one).
  tab.emit("console", consoleMessage({ url: `${origin}/software-factory/?speed=1&mode=present`, text: "Failed to load resource: the server responded with a status of 404 (Not Found)" }));
  tab.emit("console", consoleMessage({ url: `${origin}/benchmarks/`, text: "Failed to load resource: the server responded with a status of 404 (Not Found)" }));
  assert.deepEqual(runtimeErrors(), [
    "uncaught exception: TypeError: Cannot read properties of null (reading 'addEventListener')",
    `console error from ${origin}/assets/missing.png: Failed to load resource: the server responded with a status of 404 (Not Found)`,
  ]);
});

test("attachRuntimeErrorCollectors: an error-level message with no location URL is kept, and so is a page error that is not an Error", () => {
  const origin = "http://127.0.0.1:49152";
  const tab = fakeTab();
  const runtimeErrors = attachRuntimeErrorCollectors(tab, origin);
  // Only the page's own scripts can produce a message with no location URL.
  tab.emit("console", consoleMessage({ text: "Uncaught TypeError: initHero is not defined" }));
  // A rejected promise with a string reason reaches `pageerror` unwrapped.
  tab.emit("pageerror", "a rejected promise with a string reason");
  assert.deepEqual(runtimeErrors(), [
    "console error: Uncaught TypeError: initHero is not defined",
    "uncaught exception: a rejected promise with a string reason",
  ]);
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

test("dialogProblems: a clean flow reports nothing", () => {
  assert.deepEqual(dialogProblems(STORY_DIALOG.page, VIEWPORTS[0], cleanDialogFlow()), []);
});

test("dialogProblems: a dialog that never opens is the #216 dead-opener shape, and nothing downstream is asserted", () => {
  const problems = dialogProblems(STORY_DIALOG.page, VIEWPORTS[1], cleanDialogFlow({ opened: false, issueUrl: "" }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /stories\/index\.html at a 768px viewport: clicking \[data-story-open\] does not open the story dialog/);
  assert.match(problems[0], /#216/);
});

test("dialogProblems: an open dialog with no visible box is the CSS-invisible shape no stub-DOM gate can catch", () => {
  const problems = dialogProblems(STORY_DIALOG.page, VIEWPORTS[0], cleanDialogFlow({ box: { width: 0, height: 0 } }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /renders into a 0x0px box, so it is not visible at a real size/);
});

test("dialogProblems: an unmarked, wrong-text or invisible validation state is reported", () => {
  const viewport = VIEWPORTS[2];
  const unmarked = dialogProblems(STORY_DIALOG.page, viewport, cleanDialogFlow({ invalidMarked: false }));
  assert.equal(unmarked.length, 1);
  assert.match(unmarked[0], /does not mark #story-name aria-invalid="true"/);
  const wrongText = dialogProblems(STORY_DIALOG.page, viewport, cleanDialogFlow({ errorText: "" }));
  assert.equal(wrongText.length, 1);
  assert.match(wrongText[0], /shows "", not "Name or handle is required\."/);
  const hidden = dialogProblems(STORY_DIALOG.page, viewport, cleanDialogFlow({ errorBox: { width: 0, height: 0 } }));
  assert.equal(hidden.length, 1);
  assert.match(hidden[0], /validation message renders into a 0x0px box, so the state the stub-DOM test pins is not visible/);
});

test("dialogProblems: the prefilled issue URL must carry the contract the stub-DOM test pins", () => {
  const viewport = VIEWPORTS[0];
  const none = dialogProblems(STORY_DIALOG.page, viewport, cleanDialogFlow({ issueUrl: "" }));
  assert.equal(none.length, 1);
  assert.match(none[0], /opened no prefilled issue — window\.open was not called/);
  const notUrl = dialogProblems(STORY_DIALOG.page, viewport, cleanDialogFlow({ issueUrl: "contributor-story.yml" }));
  assert.equal(notUrl.length, 1);
  assert.match(notUrl[0], /"contributor-story\.yml", which is not a URL/);
  const cases = [
    [{ ...STORY_DIALOG, template: "bug.yml" }, /carries template="bug\.yml", not "contributor-story\.yml"/],
    [{ ...STORY_DIALOG, issueOrigin: "https://github.com/hivecommons/site/issues/new" }, /opens https:\/\/github\.com\/hivecommons\/site\/issues\/new, not https:\/\/github\.com\/hivecommons\/hive\/issues\/new/],
    [{ ...STORY_DIALOG, titlePrefix: "story: " }, /title is "story: Viewport Gate on Hive", not "📖 contributor story: Viewport Gate on Hive"/],
    [{ ...STORY_DIALOG, values: { ...STORY_DIALOG.values, story: "A different story." } }, /carries story="A different story\.", not "The relay picked/],
  ];
  for (const [dialog, pattern] of cases) {
    const problems = dialogProblems(STORY_DIALOG.page, viewport, cleanDialogFlow({ issueUrl: prefilledIssueUrl(dialog) }));
    assert.equal(problems.length, 1, `expected exactly the ${pattern} problem, got:\n${problems.join("\n")}`);
    assert.match(problems[0], pattern);
  }
  // A stray parameter (e.g. labels= for non-maintainers, #223) breaks the exact key set.
  const stray = dialogProblems(STORY_DIALOG.page, viewport, cleanDialogFlow({ issueUrl: `${prefilledIssueUrl()}&labels=contributor-story` }));
  assert.equal(stray.length, 1);
  assert.match(stray[0], /parameters are \["labels","name","project","role","story","template","title"\], not exactly \["name","project","role","story","template","title"\]/);
});

test("dialogProblems: selectors the markup no longer carries are named, and nothing else is asserted", () => {
  const problems = dialogProblems(STORY_DIALOG.page, VIEWPORTS[0], cleanDialogFlow({ missing: ["#story-dialog", "[data-story-open]"] }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /the markup no longer carries #story-dialog, \[data-story-open\]/);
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

test("runGate: the story dialog is driven only on its page, at every width in the matrix", async () => {
  const driver = fakeDriver();
  await runGate(driver);
  assert.deepEqual(driver.dialogAsked, VIEWPORTS.map((viewport) => `${STORY_DIALOG.page}@${viewport.name}`));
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

test("runGate: a scripted dialog regression is reported after that combination's overflow problems", async () => {
  const driver = fakeDriver({
    "stories/index.html@mobile": {
      overflow: { scrollWidth: 400, clientWidth: 320 },
      dialog: cleanDialogFlow({ opened: false }),
    },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^stories\/index\.html at a 320px viewport: the document is 400px wide/);
  assert.match(problems[1], /^stories\/index\.html at a 320px viewport: clicking \[data-story-open\]/);
});

test("runGate: scripted browser runtime errors are reported after that combination's other problems", async () => {
  const driver = fakeDriver({
    "stories/index.html@mobile": {
      overflow: { scrollWidth: 400, clientWidth: 320 },
      runtimeErrors: ["uncaught exception: TypeError: story form submit handler is gone"],
    },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^stories\/index\.html at a 320px viewport: the document is 400px wide/);
  assert.match(problems[1], /^stories\/index\.html at a 320px viewport: browser runtime error — uncaught exception: TypeError: story form submit handler is gone$/);
});

test("runGate: a synthetic page whose inline script throws and that references a missing asset fails with the page, viewport and both messages", async () => {
  // The #449 fixture: geometry clean, both scripted flows clean — the browser
  // is the only witness. Each combination opens a fake tab the real
  // collectors attach to, then reports the events a real browser would emit
  // for such a page: one uncaught exception, one 404'd same-origin asset,
  // and the harness's own aborted off-site requests.
  const origin = "http://127.0.0.1:49152";
  const driver = {
    async openPage(page, viewport) {
      const tab = fakeTab();
      const runtimeErrors = attachRuntimeErrorCollectors(tab, origin);
      tab.emit("pageerror", new Error("ReferenceError: initHero is not defined"));
      tab.emit("console", consoleMessage({ url: `${origin}/assets/fonts/missing.woff2`, text: "Failed to load resource: the server responded with a status of 404 (Not Found)" }));
      tab.emit("console", consoleMessage({ url: "https://github.com/someone.png?size=96", text: "Failed to load resource: net::ERR_FAILED" }));
      return {
        async overflowMetrics() {
          return { scrollWidth: viewport.width, clientWidth: viewport.width };
        },
        async carouselReach() {
          return { scrollable: false, slideCount: 0, current: -1, scrollLeft: 0, maxScrollLeft: 0 };
        },
        async dialogFlow() {
          return cleanDialogFlow();
        },
        async runtimeErrors() {
          return runtimeErrors();
        },
        async close() {},
      };
    },
  };
  const problems = await runGate(driver, { pages: ["synthetic.html"], viewports: [VIEWPORTS[0]] });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^synthetic\.html at a 320px viewport: browser runtime error — uncaught exception: ReferenceError: initHero is not defined$/);
  assert.match(
    problems[1],
    /^synthetic\.html at a 320px viewport: browser runtime error — console error from http:\/\/127\.0\.0\.1:49152\/assets\/fonts\/missing\.woff2: Failed to load resource: the server responded with a status of 404 \(Not Found\)$/,
  );
});

test("runGate: the page, viewport and carousel matrices are configurable", async () => {
  const driver = fakeDriver();
  assert.deepEqual(await runGate(driver, { pages: ["a.html"], viewports: [{ name: "tiny", width: 240 }] }), []);
  assert.deepEqual(driver.opened, ["a.html@tiny"]);
  assert.deepEqual(driver.carouselAsked, [], "a page outside the carousel config is not asked for carousel reach");
  assert.deepEqual(driver.dialogAsked, [], "a page outside the story dialog config is not asked for the dialog flow");
  const narrowed = fakeDriver();
  assert.deepEqual(
    await runGate(narrowed, { pages: ["index.html"], viewports: [{ name: "tablet", width: 768 }], carousel: { ...CAROUSEL, viewportNames: ["tablet"] } }),
    [],
  );
  assert.deepEqual(narrowed.carouselAsked, ["index.html@tablet"]);
  const dialogOnly = fakeDriver();
  assert.deepEqual(
    await runGate(dialogOnly, { pages: ["stories/index.html"], viewports: [{ name: "mobile", width: 320 }], storyDialog: { ...STORY_DIALOG, viewportNames: ["mobile"] } }),
    [],
  );
  assert.deepEqual(dialogOnly.dialogAsked, ["stories/index.html@mobile"]);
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
        async dialogFlow() {
          throw new Error("not reached");
        },
        async runtimeErrors() {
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
  // 404.html is the site's third self-styled content page: it carries its own
  // inline <style> (no stylesheet shared with the other two) and Pages serves
  // it for every unknown path, so only this gate can see a layout regression
  // there (#444).
  assert.ok(PAGES.includes("404.html"), "404.html is the site's third self-styled content page — the gate must render it");
  const index = readFileSync(join(ROOT, "index.html"), "utf8");
  for (const selector of [CAROUSEL.root, CAROUSEL.track, CAROUSEL.slide, CAROUSEL.next]) {
    assert.ok(index.includes(selector.slice(1, -1)), `index.html no longer carries ${selector}`);
  }
  assert.ok(index.includes(`classList.toggle('${CAROUSEL.currentClass}'`), "the projects script no longer marks its current slide");
  assert.ok(PAGES.includes(CAROUSEL.page), "the carousel page must be one the gate renders");
});

test("live tree: the gate queries the story dialog selectors the stories page carries, and the contract matches the page script", () => {
  const stories = readFileSync(join(ROOT, "stories", "index.html"), "utf8");
  // The ids and attribute names each selector needs present in the markup.
  const tokens = (selector) => [...selector.matchAll(/#([\w-]+)|\[([^\]=]+)/g)].map((m) => m[1] ?? m[2]);
  for (const selector of [STORY_DIALOG.open, STORY_DIALOG.dialog, STORY_DIALOG.submit, STORY_DIALOG.invalid, STORY_DIALOG.error, ...Object.values(STORY_DIALOG.fields)]) {
    for (const token of tokens(selector)) {
      assert.ok(stories.includes(token), `stories/index.html no longer carries ${token} (from ${selector})`);
    }
  }
  assert.ok(PAGES.includes(STORY_DIALOG.page), "the story dialog page must be one the gate renders");
  for (const name of STORY_DIALOG.viewportNames) {
    assert.ok(VIEWPORTS.some((viewport) => viewport.name === name), `STORY_DIALOG names viewport "${name}" but VIEWPORTS does not`);
  }
  // The pinned contract must stay the one the page script actually builds.
  assert.ok(stories.includes(`"${STORY_DIALOG.template}"`), "the page script no longer prefills the contributor-story template");
  assert.ok(stories.includes(`"${STORY_DIALOG.titlePrefix}"`), "the page script no longer builds the pinned title prefix");
  assert.ok(stories.includes(`"${STORY_DIALOG.issueOrigin}"`), "the page script no longer opens the pinned issue origin");
  assert.ok(stories.includes(`"${STORY_DIALOG.validationMessage}"`), "the page script no longer shows the pinned validation message");
  assert.ok(stories.includes(`value="${STORY_DIALOG.values.role}"`), `the role value ${JSON.stringify(STORY_DIALOG.values.role)} is no longer an option the select carries`);
});

test("live tree: the prefixes the runtime-error collector ignores are exactly the project sites check-links.sh probes live", () => {
  // A project site referenced as a subresource (the software-factory iframe
  // is one in index.html) 404s on the local server while the live domain
  // serves it, so the collector must skip it — and the list must not drift
  // from the one check-links.sh already maintains.
  const checkLinks = readFileSync(join(ROOT, "scripts", "check-links.sh"), "utf8");
  const projectSites = [...(/PROJECT_SITES=\(([\s\S]*?)\)/.exec(checkLinks)?.[1] ?? "").matchAll(/(\/[\w-]+\/)/g)].map((m) => m[1]);
  assert.ok(projectSites.length >= 2, `could not read PROJECT_SITES from scripts/check-links.sh (found ${JSON.stringify(projectSites)})`);
  assert.deepEqual(
    [...PROJECT_SITE_PREFIXES].sort(),
    [...projectSites].sort(),
    "PROJECT_SITE_PREFIXES must track check-links.sh's PROJECT_SITES — a project site the gate renders as a subresource would otherwise fail on a clean tree",
  );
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
    assert.match(result.stderr, /npm ci/);
    assert.match(result.stderr, /npx playwright install chromium/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pinnedPlaywrightVersion reads the pin from package.json text and tolerates a missing or malformed manifest", () => {
  assert.equal(pinnedPlaywrightVersion('{"devDependencies":{"playwright":"1.66.1"}}'), "1.66.1");
  assert.equal(pinnedPlaywrightVersion('{"devDependencies":{}}'), null);
  assert.equal(pinnedPlaywrightVersion('{"dependencies":{"playwright":"1.0.0"}}'), null, "only a devDependencies pin counts");
  assert.equal(pinnedPlaywrightVersion("not json"), null);
});

test("live tree: the Playwright pin is one version across package.json, package-lock.json and the CLI hint", () => {
  // CI's `viewport` job runs `npm ci`, which installs exactly what
  // package-lock.json pins; Dependabot rotates both. This is the drift guard
  // the pin had no update path for (#436): one version, three places.
  const manifest = readFileSync(join(ROOT, "package.json"), "utf8");
  const pin = pinnedPlaywrightVersion(manifest);
  assert.ok(/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(pin ?? ""), `package.json must pin an exact playwright version (found ${JSON.stringify(pin)})`);
  assert.equal(pinnedPlaywrightVersion(), pin, "the CLI hint reads the pin from the repository's own package.json");
  const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
  assert.equal(
    lock.packages?.[""]?.devDependencies?.playwright,
    pin,
    "package-lock.json's root manifest drifts from package.json — npm ci installs the lockfile's pin",
  );
  assert.equal(
    lock.packages?.["node_modules/playwright"]?.version,
    pin,
    "package-lock.json pins a different playwright than package.json — npm ci installs the lockfile's version",
  );
});

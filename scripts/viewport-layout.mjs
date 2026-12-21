#!/usr/bin/env node
// Rendered-viewport layout gate: the only check in this repository that loads a
// committed page in a real browser. Every other gate reads markup, CSS text or
// a stub DOM whose geometry the test itself feeds in, so how the real stylesheet
// composes at a real viewport width is never exercised — which is how the two
// shipped layout regressions reached production with every check green: the
// hero title clipped on 320px viewports after a `white-space: nowrap` change
// (#364), and the projects carousel could not reach its last slides on desktop
// and tablet widths (#408); both were caught on the live site after deploy.
// This gate renders each page in headless Chromium at a small width matrix and
// asserts the invariants those regressions broke:
//   1. no horizontal overflow — documentElement.scrollWidth stays within the
//      viewport (would have caught #364);
//   2. the projects carousel reaches its last slide wherever its track scrolls
//      (would have caught #408);
//   3. the Share-your-story dialog on /stories/ opens at a real visible size,
//      shows its validation state, and produces the prefilled issue URL the
//      stub-DOM test pins (#435) — the dialog's script is otherwise exercised
//      only against a stub DOM, and it already shipped one dead opener (#216).
// The decision logic lives in the exported functions below and is tested
// against a fake driver, zero dependencies, by scripts/viewport-layout.test.mjs.
// The browser is the gate's single dependency: CI's `viewport` job installs
// Playwright pinned (package.json / package-lock.json, rotated by Dependabot's
// npm ecosystem) and its Chromium; locally, run
//   npm ci && npx playwright install chromium
// first (see README.md, Local preview and running the checks).
// Usage: node scripts/viewport-layout.mjs
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// The Playwright version the tree pins, read from package.json so the CLI's
// install hint cannot drift from the manifest Dependabot rotates (#436).
// Returns null when the manifest is missing or unreadable rather than throwing:
// the hint is printed exactly when the environment is already broken.
export function pinnedPlaywrightVersion(packageJsonText) {
  try {
    const text = packageJsonText ?? readFileSync(join(ROOT, "package.json"), "utf8");
    const pin = JSON.parse(text).devDependencies?.playwright;
    return typeof pin === "string" ? pin : null;
  } catch {
    return null;
  }
}

// The content pages the gate renders: the site's self-styled pages. index.html
// and stories/index.html carry the site stylesheet and nav; 404.html carries
// its own inline <style> (page-404.test.mjs pins it as neither a redirect
// shortcut nor a stylesheet-sharer), and GitHub Pages serves it for every
// unknown path — the availability probe watches it on the live site too — so
// a CSS edit there could ship a layout regression with every other gate
// green. Every other committed page is a redirect shortcut or shares these
// pages' stylesheet and nav.
export const PAGES = ["index.html", "stories/index.html", "404.html"];

// The width matrix. 320px is the viewport the #364 hero clip shipped on, 768px
// the tablet width #408 was reported at, 1280px a common desktop width.
export const VIEWPORTS = [
  { name: "mobile", width: 320 },
  { name: "tablet", width: 768 },
  { name: "desktop", width: 1280 },
];

// Viewport height only needs to be tall enough to lay the pages out.
export const PAGE_HEIGHT = 800;

// The projects carousel is asserted only on the page and at the widths where
// #408 shipped: the widths at which its track actually scrolls. The selectors
// are the ones the inline script queries (page-markup.test.mjs pins them to the
// markup, so a renamed attribute fails the fast suite before this gate runs).
export const CAROUSEL = {
  page: "index.html",
  viewportNames: ["tablet", "desktop"],
  root: "[data-carousel]",
  track: "[data-car-track]",
  slide: "[data-slide]",
  next: "[data-car-next]",
  currentClass: "is-current",
  settleMs: 250,
};

// The Share-your-story dialog is asserted on the page that carries it, at every
// width in the matrix: it is that page's main contributor-conversion path, and
// its script is otherwise covered only against a stub DOM whose geometry the
// test itself feeds in (scripts/story-dialog.test.mjs) — so a CSS change that
// renders the opened dialog invisible, or a real-browser-only breakage of
// showModal(), passes every other gate. The selectors are the ones the page
// script queries; the self-test pins them to the markup. `values` are what the
// browser step enters, and the URL assertions expect them back, so this gate
// and story-dialog.test.mjs pin the same prefilled-issue contract.
export const STORY_DIALOG = {
  page: "stories/index.html",
  viewportNames: ["mobile", "tablet", "desktop"],
  open: "[data-story-open]",
  dialog: "#story-dialog",
  submit: "#story-form button[type='submit']",
  invalid: "#story-name",
  error: "#story-name-error",
  fields: {
    name: "#story-name",
    project: "#story-project",
    role: "#story-role",
    story: "#story-text",
  },
  values: {
    name: "Viewport Gate",
    project: "Hive",
    role: "first-time contributor",
    story: "The relay picked a good-first-issue and the fix merged within the hour.",
  },
  validationMessage: "Name or handle is required.",
  issueOrigin: "https://github.com/hivecommons/hive/issues/new",
  template: "contributor-story.yml",
  titlePrefix: "📖 contributor story: ",
};

// One problem per overflowing page/viewport combination, none when the document
// fits. 1px is tolerated so rounding cannot fail the gate.
export function overflowProblems(page, viewport, metrics) {
  if (metrics.scrollWidth > metrics.clientWidth + 1) {
    return [
      `${page} at a ${viewport.width}px viewport: the document is ${metrics.scrollWidth}px wide but the viewport only ${metrics.clientWidth}px — horizontal overflow (the #364 hero-clip shape)`,
    ];
  }
  return [];
}

// One problem per way the carousel can fail to reach its last slides. A track
// that does not scroll (narrow viewports lay the slides out whole) has nothing
// to reach, so it is not asserted. `reach` is what the browser reports after
// clicking Next through every slide:
//   { scrollable, slideCount, current, scrollLeft, maxScrollLeft }
export function carouselProblems(page, viewport, reach) {
  if (!reach.scrollable) return [];
  const problems = [];
  const last = reach.slideCount - 1;
  if (reach.current !== last) {
    problems.push(
      `${page} at a ${viewport.width}px viewport: after clicking Next through every slide the current slide is ${reach.current}, never the last (${last}) — the carousel cannot reach its last slides (the #408 shape)`,
    );
  }
  if (reach.scrollLeft < reach.maxScrollLeft - 1) {
    problems.push(
      `${page} at a ${viewport.width}px viewport: the carousel track stopped at ${reach.scrollLeft}px of its ${reach.maxScrollLeft}px maximum scroll — the last slides are never shown (the #408 shape)`,
    );
  }
  return problems;
}

// One problem per way the Share-your-story flow can fail in a real browser.
// `flow` is what the browser reports after clicking the opener, submitting the
// empty form, then submitting a filled one with `window.open` stubbed:
//   { missing, opened, box, invalidMarked, errorText, errorBox, issueUrl }
export function dialogProblems(page, viewport, flow, dialog = STORY_DIALOG) {
  const where = `${page} at a ${viewport.width}px viewport`;
  const problems = [];
  if (flow.missing?.length) {
    problems.push(`${where}: the markup no longer carries ${flow.missing.join(", ")} — the dialog step cannot run`);
    return problems;
  }
  if (!flow.opened) {
    problems.push(`${where}: clicking ${dialog.open} does not open the story dialog — the Share-your-story flow is dead (the #216 dead-opener shape)`);
    return problems;
  }
  if (flow.box.width <= 0 || flow.box.height <= 0) {
    problems.push(`${where}: the open story dialog renders into a ${flow.box.width}x${flow.box.height}px box, so it is not visible at a real size — a CSS change no stub-DOM gate can see`);
  }
  if (!flow.invalidMarked) {
    problems.push(`${where}: submitting the empty story form does not mark ${dialog.invalid} aria-invalid="true"`);
  }
  if (flow.errorText !== dialog.validationMessage) {
    problems.push(`${where}: submitting the empty story form shows ${JSON.stringify(flow.errorText)}, not "${dialog.validationMessage}"`);
  }
  if (flow.errorBox.width <= 0 || flow.errorBox.height <= 0) {
    problems.push(`${where}: the validation message renders into a ${flow.errorBox.width}x${flow.errorBox.height}px box, so the state the stub-DOM test pins is not visible`);
  }
  problems.push(...issueUrlProblems(where, flow.issueUrl, dialog));
  return problems;
}

// The prefilled-issue URL contract story-dialog.test.mjs pins, asserted against
// what the real browser handed to window.open: same origin and path, same
// template, same title, same field values, no stray parameters (optional
// fields must stay absent when blank).
function issueUrlProblems(where, issueUrl, dialog) {
  if (!issueUrl) {
    return [`${where}: submitting a valid story opened no prefilled issue — window.open was not called`];
  }
  let url;
  try {
    url = new URL(issueUrl);
  } catch {
    return [`${where}: submitting a valid story opened ${JSON.stringify(issueUrl)}, which is not a URL`];
  }
  const problems = [];
  if (url.origin + url.pathname !== dialog.issueOrigin) {
    problems.push(`${where}: the prefilled issue opens ${url.origin + url.pathname}, not ${dialog.issueOrigin}`);
  }
  const params = url.searchParams;
  if (params.get("template") !== dialog.template) {
    problems.push(`${where}: the prefilled issue carries template=${JSON.stringify(params.get("template"))}, not "${dialog.template}"`);
  }
  const title = `${dialog.titlePrefix}${dialog.values.name} on ${dialog.values.project}`;
  if (params.get("title") !== title) {
    problems.push(`${where}: the prefilled issue title is ${JSON.stringify(params.get("title"))}, not "${title}"`);
  }
  for (const [field, expected] of Object.entries(dialog.values)) {
    if (params.get(field) !== expected) {
      problems.push(`${where}: the prefilled issue carries ${field}=${JSON.stringify(params.get(field))}, not ${JSON.stringify(expected)}`);
    }
  }
  const keys = [...params.keys()].sort();
  const expectedKeys = [...Object.keys(dialog.values), "template", "title"].sort();
  if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) {
    problems.push(`${where}: the prefilled issue parameters are ${JSON.stringify(keys)}, not exactly ${JSON.stringify(expectedKeys)} — optional fields must stay absent when blank`);
  }
  return problems;
}

// Renders every page at every viewport through `driver` and returns the list of
// layout problems (empty when the layout is clean). `driver.openPage(page,
// viewport)` resolves to a handle with `overflowMetrics()`, `carouselReach(
// carousel)`, `dialogFlow(storyDialog)` and `close()`. scripts/
// viewport-layout.test.mjs drives a fake one; the CLI block below drives a real
// Chromium through the same interface.
export async function runGate(driver, { pages = PAGES, viewports = VIEWPORTS, carousel = CAROUSEL, storyDialog = STORY_DIALOG } = {}) {
  const problems = [];
  for (const page of pages) {
    for (const viewport of viewports) {
      const handle = await driver.openPage(page, viewport);
      try {
        problems.push(...overflowProblems(page, viewport, await handle.overflowMetrics()));
        if (page === carousel.page && carousel.viewportNames.includes(viewport.name)) {
          problems.push(...carouselProblems(page, viewport, await handle.carouselReach(carousel)));
        }
        if (page === storyDialog.page && storyDialog.viewportNames.includes(viewport.name)) {
          problems.push(...dialogProblems(page, viewport, await handle.dialogFlow(storyDialog), storyDialog));
        }
      } finally {
        await handle.close();
      }
    }
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let playwright;
  try {
    playwright = await import("playwright");
  } catch {
    console.error("viewport-layout: the playwright package is not installed — this gate's single dependency.");
    const pin = pinnedPlaywrightVersion() ?? "the version package.json pins";
    console.error(`Install it as CI does: npm ci (package.json pins playwright@${pin})`);
    console.error("Then install the browser it drives: npx playwright install chromium");
    process.exitCode = 1;
  }
  if (playwright) {
    // A minimal static server: the pages reference their stylesheet, fonts and
    // images root-absolutely (/style.css), which file:// URLs cannot resolve.
    const TYPES = {
      ".css": "text/css; charset=utf-8",
      ".html": "text/html; charset=utf-8",
      ".ico": "image/x-icon",
      ".jpg": "image/jpeg",
      ".json": "application/json",
      ".png": "image/png",
      ".svg": "image/svg+xml",
      ".txt": "text/plain; charset=utf-8",
      ".woff": "font/woff",
      ".woff2": "font/woff2",
      ".xml": "text/xml; charset=utf-8",
    };
    const server = createServer((request, response) => {
      const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
      const file = resolve(join(ROOT, pathname));
      if (!file.startsWith(ROOT + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
        response.writeHead(404).end("not found");
        return;
      }
      response.writeHead(200, { "content-type": TYPES[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream" });
      response.end(readFileSync(file));
    });
    await new Promise((started) => server.listen(0, "127.0.0.1", started));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await playwright.chromium.launch();
    const driver = {
      async openPage(page, viewport) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: PAGE_HEIGHT },
          // Reduced motion makes the carousel scroll instantly (behavior
          // "auto") and turns its auto-advance off, so the run is deterministic.
          reducedMotion: "reduce",
        });
        // The layout does not depend on third-party content (off-site avatars
        // carry width/height attributes); aborting those requests keeps the run
        // hermetic and the load event fast.
        await context.route("**/*", (route) =>
          route.request().url().startsWith(origin) ? route.continue() : route.abort(),
        );
        const tab = await context.newPage();
        await tab.goto(`${origin}/${page}`, { waitUntil: "load" });
        await tab.evaluate(() => document.fonts.ready.then(() => true)); // fonts change text width
        return {
          async overflowMetrics() {
            const metrics = await tab.evaluate(() => ({
              scrollWidth: document.documentElement.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
            }));
            console.log(`${page} at ${viewport.width}px: document ${metrics.scrollWidth}px wide, viewport ${metrics.clientWidth}px`);
            if (metrics.scrollWidth > metrics.clientWidth + 1) {
              // Name what sticks out so a failing run points at the element, not just the width.
              const offenders = await tab.evaluate((limit) => [...document.body.querySelectorAll("*")]
                .map((el) => ({ el, right: Math.round(el.getBoundingClientRect().right), clipped: (() => { for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).overflowX !== "visible") return true; return false; })() }))
                .filter((o) => o.right > limit && !o.clipped)
                .slice(0, 8)
                .map((o) => `${o.el.tagName.toLowerCase()}${o.el.id ? "#" + o.el.id : ""}${o.el.className && typeof o.el.className === "string" ? "." + o.el.className.trim().split(/\s+/).join(".") : ""} right=${o.right}px`),
              metrics.clientWidth);
              for (const line of offenders) console.log(`  overflowing: ${line}`);
            }
            return metrics;
          },
          async carouselReach(carousel) {
            const reach = await tab.evaluate(async (car) => {
              const root = document.querySelector(car.root);
              const track = root.querySelector(car.track);
              const slides = Array.from(root.querySelectorAll(car.slide));
              const maxScrollLeft = track.scrollWidth - track.clientWidth;
              const reach = { scrollable: maxScrollLeft > 1, slideCount: slides.length, current: -1, scrollLeft: track.scrollLeft, maxScrollLeft };
              if (!reach.scrollable) return reach;
              const next = document.querySelector(car.next);
              for (let i = 1; i < slides.length; i++) {
                next.click();
                await new Promise((settled) => setTimeout(settled, car.settleMs));
              }
              await new Promise((settled) => setTimeout(settled, car.settleMs));
              reach.current = slides.findIndex((slide) => slide.classList.contains(car.currentClass));
              reach.scrollLeft = track.scrollLeft;
              return reach;
            }, carousel);
            console.log(`${page} at ${viewport.width}px: carousel current slide ${reach.current + 1}/${reach.slideCount}, scrolled ${reach.scrollLeft}/${reach.maxScrollLeft}px`);
            return reach;
          },
          async dialogFlow(dialog) {
            const flow = await tab.evaluate(async (dlg) => {
              const flow = { missing: [], opened: false, box: { width: 0, height: 0 }, invalidMarked: false, errorText: "", errorBox: { width: 0, height: 0 }, issueUrl: "" };
              const selectors = [dlg.open, dlg.dialog, dlg.submit, dlg.invalid, dlg.error, ...Object.values(dlg.fields)];
              flow.missing = selectors.filter((selector) => !document.querySelector(selector));
              if (flow.missing.length) return flow;
              const frame = () => new Promise((painted) => requestAnimationFrame(() => painted()));
              // 1. The opener must open the dialog, and it must lay out at a real size.
              document.querySelector(dlg.open).click();
              await frame();
              const modal = document.querySelector(dlg.dialog);
              flow.opened = Boolean(modal.open);
              if (flow.opened) {
                const rect = modal.getBoundingClientRect();
                flow.box = { width: Math.round(rect.width), height: Math.round(rect.height) };
              }
              // 2. The empty submit must show the pinned validation state, visibly.
              document.querySelector(dlg.submit).click();
              await frame();
              flow.invalidMarked = document.querySelector(dlg.invalid).getAttribute("aria-invalid") === "true";
              const error = document.querySelector(dlg.error);
              flow.errorText = error.textContent;
              const errorRect = error.getBoundingClientRect();
              flow.errorBox = { width: Math.round(errorRect.width), height: Math.round(errorRect.height) };
              // 3. A filled submit must open the prefilled issue URL. window.open
              //    is stubbed so the run stays hermetic and the URL is captured
              //    instead of navigated to.
              for (const [field, selector] of Object.entries(dlg.fields)) {
                const input = document.querySelector(selector);
                input.value = dlg.values[field];
                input.dispatchEvent(new Event("input", { bubbles: true }));
              }
              const opened = [];
              window.open = (url, target) => {
                const stub = { url, target, opener: null, location: "" };
                opened.push(stub);
                return stub;
              };
              document.querySelector(dlg.submit).click();
              flow.issueUrl = opened.length === 1 ? opened[0].location : "";
              return flow;
            }, dialog);
            console.log(`${page} at ${viewport.width}px: story dialog ${flow.opened ? `open at ${flow.box.width}x${flow.box.height}px` : "did not open"}, validation ${flow.errorText === dialog.validationMessage ? "shown" : "not shown"}, prefilled issue ${flow.issueUrl ? "opened" : "not opened"}`);
            return flow;
          },
          async close() {
            await context.close();
          },
        };
      },
    };
    try {
      const problems = await runGate(driver);
      if (problems.length) {
        for (const problem of problems) console.error(`viewport-layout: ${problem}`);
        console.error(`viewport-layout: ${problems.length} layout problem(s)`);
        process.exitCode = 1;
      } else {
        console.log(`viewport-layout: ${PAGES.length * VIEWPORTS.length} page/viewport combination(s) rendered clean`);
      }
    } catch (error) {
      console.error(`viewport-layout: ${error && error.message ? error.message : error}`);
      process.exitCode = 1;
    } finally {
      await browser.close();
      server.close();
    }
  }
}

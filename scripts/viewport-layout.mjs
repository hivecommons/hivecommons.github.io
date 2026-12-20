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
//      (would have caught #408).
// The decision logic lives in the exported functions below and is tested
// against a fake driver, zero dependencies, by scripts/viewport-layout.test.mjs.
// The browser is the gate's single dependency: CI's `viewport` job installs
// Playwright pinned and its Chromium; locally, run
//   npm install --no-save playwright && npx playwright install chromium
// first (see README.md, Local preview and running the checks).
// Usage: node scripts/viewport-layout.mjs
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// The content pages the gate renders: the two pages the availability probe
// watches on the live site. Every other committed page is a redirect shortcut
// or shares these pages' stylesheet and nav.
export const PAGES = ["index.html", "stories/index.html"];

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

// Renders every page at every viewport through `driver` and returns the list of
// layout problems (empty when the layout is clean). `driver.openPage(page,
// viewport)` resolves to a handle with `overflowMetrics()`, `carouselReach(
// carousel)` and `close()`. scripts/viewport-layout.test.mjs drives a fake one;
// the CLI block below drives a real Chromium through the same interface.
export async function runGate(driver, { pages = PAGES, viewports = VIEWPORTS, carousel = CAROUSEL } = {}) {
  const problems = [];
  for (const page of pages) {
    for (const viewport of viewports) {
      const handle = await driver.openPage(page, viewport);
      try {
        problems.push(...overflowProblems(page, viewport, await handle.overflowMetrics()));
        if (page === carousel.page && carousel.viewportNames.includes(viewport.name)) {
          problems.push(...carouselProblems(page, viewport, await handle.carouselReach(carousel)));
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
    console.error("Install it without adding a package.json: npm install --no-save playwright@1.66.1");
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

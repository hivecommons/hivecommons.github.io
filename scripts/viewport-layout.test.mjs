// Fixture tests for the rendered-viewport layout gate. The gate's decision
// logic — which pages, widths, browser engines and color schemes to render,
// what counts as the emulated scheme taking effect, what counts as
// overflow, what counts as the carousel reaching its last slides, what counts
// as the
// Share-your-story dialog opening, validating and prefilling, what counts as
// the ACMM tablist revealing a level's detail panel, what counts as the hero
// carousel showing exactly one slide, what counts as a browser runtime error
// and which of those the hermetic harness itself causes, what counts as the
// no-JavaScript state rendering (the html class the toggle never replaced,
// the fallback hero showing exactly its first slide, the dead controls the
// .no-js rules must keep hidden, the level panels stacked in normal flow), as a
// keyboard-focused control showing visible focus, as the dialog's focus trap
// holding and wrapping, as the ACMM tablist being reachable and operable
// from the keyboard, and as the carousels' controls being reachable by Tab
// and activatable with Enter and Space, and as the front door's first-load
// bytes fitting the weight budget minus the sibling iframe's pinned
// allowance (#633), what to report — is
// pure and driven here against a fake driver and a fake tab; driving a real
// browser for each engine through the same interface is CI's `viewport` job
// (see README.md, Checks).
// Zero dependencies.
// Usage: node --test scripts/viewport-layout.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, htmlFiles, isRedirectPage } from "./html-pages.mjs";
import { ACMM, CAROUSEL, CAROUSEL_KEYBOARD, ENGINES, HERO, KEYBOARD, MOTION, NO_JS, PAGES, PROJECT_SITE_PREFIXES, SCHEMES, SCHEME_MARKER, STORY_DIALOG, VIEWPORTS, WEIGHT, acmmKeyboardProblems, acmmProblems, attachRuntimeErrorCollectors, carouselKeyboardProblems, carouselProblems, dialogKeyboardProblems, dialogProblems, engineWithheldScrolls, firstLoadBudgetProblems, focusVisibilityProblems, heroProblems, motionProblems, noJsProblems, overflowProblems, paletteBackgrounds, pinnedPlaywrightVersion, runGate, runtimeErrorProblems, schemeProblems } from "./viewport-layout.mjs";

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

// A clean ACMM tablist flow: every selector present, the clicked level's tab
// activated, its panel visible (non-zero box, computed opacity 1, clickable)
// and the previously active panel hidden (opacity 0, not clickable).
function cleanAcmmFlow(over = {}) {
  return {
    missing: [],
    activated: true,
    activeBox: { width: 720, height: 260 },
    activeOpacity: 1,
    activePointerEvents: "auto",
    previousOpacity: 0,
    previousPointerEvents: "none",
    ...over,
  };
}

// A clean hero carousel: every selector present, exactly one slide (the first)
// laying out at a visible size after load.
function cleanHeroFlow(over = {}) {
  return {
    missing: [],
    slideCount: 4,
    visible: [{ index: 0, width: 1280, height: 420 }],
    ...over,
  };
}

// A clean scheme marker per emulated scheme: body computes exactly the
// background-color that scheme's palette token paints. The values mirror the
// live style.css palettes (dark #14110b, light #f6efe0) so a scripted
// regression can flip one combination onto the other scheme's color.
const CLEAN_SCHEME_MARKERS = {
  dark: { background: "rgb(20, 17, 11)", expected: "#14110b" },
  light: { background: "rgb(246, 239, 224)", expected: "#f6efe0" },
};

// A clean default-motion flow: the emulation took effect, the hero advanced
// exactly one slide within the bounded window, both carousels held while the
// pointer was inside and resumed after it left, and the projects track
// reached its last slide through the smooth-scroll path.
function cleanMotionFlow(over = {}) {
  return {
    missing: [],
    emulated: true,
    heroAdvances: 1,
    heroHeldOnHover: true,
    projectsHeldOnHover: true,
    heroResumedAfterHover: true,
    projectsResumedAfterHover: true,
    reach: { scrollable: true, slideCount: 12, current: 11, scrollLeft: 2208, maxScrollLeft: 2208 },
    heroAssessed: true,
    projectsAssessed: true,
    ...over,
  };
}

// A clean no-JavaScript flow: the html element kept its no-js class (the
// toggle never ran), the fallback hero shows exactly its first slide at a
// real size, the hero controls and story openers lay out at no size (the
// .no-js display rules compose), and every ACMM level panel lays out
// stacked in the grid's normal flow. The decision function is page-scoped,
// so one shape serves every rendered page.
function cleanNoJsFlow(over = {}) {
  return {
    htmlClasses: "no-js",
    keptNoJs: true,
    heroSlideCount: 4,
    heroVisible: [{ index: 0, width: 1280, height: 420 }],
    heroControlsCount: 1,
    heroControlsVisible: 0,
    storyOpenerCount: 2,
    storyOpenerVisible: 0,
    panelCount: 6,
    panelVisible: 6,
    panelsOverlap: false,
    ...over,
  };
}

// A keyboard-focus landing the walk reports for a control the :focus-visible
// rules ring: outline 2px solid, no box-shadow (links, buttons, inputs).
function visibleLanding(over = {}) {
  return { label: "a.skip", outlineWidth: "2px", outlineStyle: "solid", boxShadow: "none", ...over };
}

// A clean Tab walk: every press landed on a control with a visible focus
// indication. The three landing shapes mirror what the real browsers report:
// the shared :focus-visible rule (outline 2px solid), the dots and ACMM cards
// that replace the outline with a box-shadow, and 404.html's UA default ring
// (outline 1px auto — width set, style auto, no explicit rule at all).
function cleanFocusWalk(over = {}) {
  return {
    landings: [
      visibleLanding(),
      visibleLanding({ label: "button.btn.btn-story" }),
      { label: "button.dot", outlineWidth: "0px", outlineStyle: "none", boxShadow: "0px 0px 0px 3px rgb(20, 17, 11), 0px 0px 0px 5px rgb(224, 163, 58)" },
      { label: "a", outlineWidth: "1px", outlineStyle: "auto", boxShadow: "none" },
    ],
    ...over,
  };
}

// A clean keyboard dialog flow: the dialog opened, focused its name field,
// trapped every Tab inside, wrapped at both ends, every landing visibly
// focused, Escape closed the dialog and restored focus to the opener.
function cleanDialogKeyboardFlow(over = {}) {
  return {
    missing: [],
    opened: true,
    focusedOnOpen: true,
    leaked: [],
    wrappedForward: true,
    wrappedBackward: true,
    escapeClosed: true,
    focusRestored: true,
    landings: [visibleLanding({ label: "input#story-name" }), visibleLanding({ label: "a" })],
    ...over,
  };
}

// A clean ACMM keyboard flow: a level button reached by Tab with a visible
// focus indication (the acmm-card replaces the outline with a box-shadow),
// ArrowRight moving the selection and the focus, and Enter selecting the
// focused tab and activating its panel.
function cleanAcmmKeyboardFlow(over = {}) {
  return {
    missing: [],
    reached: true,
    tabs: 39,
    focus: { label: "button#acmm-tab-2.acmm-card", outlineWidth: "0px", outlineStyle: "none", boxShadow: "0px 0px 0px 3px color-mix(in srgb, rgb(224, 163, 58) 28%, transparent)" },
    arrowMoved: true,
    arrowFocused: true,
    entered: { selected: true, panelActive: true, panelHidden: "false" },
    ...over,
  };
}

// A clean hero carousel keyboard flow: the Next button reached by Tab with a
// visible focus indication, Enter advancing exactly one slide, and a dot
// whose slide is not the current one reached first (the hero's dots precede
// its Next button in the tab order and carry no roving tabindex) and
// Space-activated onto its own slide.
function cleanHeroCarouselKeyboardFlow(over = {}) {
  return {
    missing: [],
    slideCount: 4,
    enter: { reached: true, tabs: 21, focus: visibleLanding({ label: "button.hero-btn" }), before: 1, after: 2 },
    space: { reached: true, tabs: 19, focus: visibleLanding({ label: "button.hero-dot" }), index: 1, before: 0, after: 1 },
    ...over,
  };
}

// A clean projects carousel keyboard flow: the Next button reached by Tab,
// Enter advancing exactly one slide, and Space pressed on the same button
// (the projects dots carry a roving tabindex, so only the current slide's
// own dot is ever reachable) advancing it one more.
function cleanProjectsCarouselKeyboardFlow(over = {}) {
  return {
    missing: [],
    slideCount: 12,
    enter: { reached: true, tabs: 15, focus: visibleLanding({ label: "button.car-btn" }), before: 3, after: 4 },
    space: { reached: true, tabs: 15, focus: visibleLanding({ label: "button.car-btn" }), index: -1, before: 4, after: 5 },
    ...over,
  };
}

// A clean first-load weight measurement (#633): the front door's own
// first-load bytes, at the realistic end of what an engine transfers today
// (the document, the stylesheet, the font faces its rendered text uses, the
// eager images and possibly the favicon — the static worst case across all
// of those is ~643KB), comfortably inside the budget minus the sibling
// iframe's pinned allowance. `requests` only rides the driver's log; the
// decision reads `bytes` alone.
function cleanWeightMeasurement(over = {}) {
  return {
    bytes: 500000,
    requests: [
      { path: "/index.html", bytes: 67344 },
      { path: "/style.css", bytes: 43247 },
      { path: "/assets/fonts/IBMPlexSans-normal-400.woff2", bytes: 45712 },
    ],
    ...over,
  };
}

// The completeness rule the gate's PAGES list had no enforcement for (#459).
// Every static gate iterates htmlFiles() and filters redirect shortcuts out
// with isRedirectPage(), so a newly added content page is picked up by them
// automatically — but PAGES was a hardcoded list nothing compared against the
// tree, so a new self-styled content page passed every gate in CI without ever
// being loaded in a browser: zero rendered-viewport coverage, silently, which
// is exactly the regression class this gate exists to catch. One problem per
// content page the gate does not render, and per redirect shortcut it renders
// by mistake (the gate would load the shortcut's meta refresh, not the content
// page it forwards to). All paths are root-relative with forward slashes, the
// shape PAGES and the live-tree enumeration both use.
function pageCoverageProblems(contentPages, redirectPages, pages) {
  const problems = [];
  for (const page of contentPages) {
    if (!pages.includes(page)) {
      problems.push(`${page} is a committed content page but is not in the gate's PAGES list — it would ship with zero browser-rendered coverage (the #459 shape)`);
    }
  }
  for (const page of redirectPages) {
    if (pages.includes(page)) {
      problems.push(`${page} is a redirect shortcut but is in the gate's PAGES list — the gate would render the shortcut's meta refresh, never the content page it forwards to`);
    }
  }
  return problems;
}

// A driver whose scripted combinations (keyed "engine:page@viewportName:scheme",
// "motion:engine:page@viewportName:scheme" for the default-motion render, or
// "no-js:engine:page@viewportName:scheme" for the no-JavaScript render)
// report the given geometry; unscripted combinations are clean. It records
// what it opened, which combinations were asked for the scheme marker, the
// Tab walk, the carousels' keyboard flow, carousel reach, the story dialog's
// keyboard and pointer flows, the ACMM tablist's pointer and keyboard flows,
// the hero carousel, the front door's first-load weight (#633), the
// default-motion flow and the no-JavaScript flow, and
// which handles closed.
function fakeDriver(scripted = {}) {
  const opened = [];
  const schemeAsked = [];
  const walkAsked = [];
  const carouselKeyboardAsked = [];
  const carouselAsked = [];
  const dialogKeyboardAsked = [];
  const dialogAsked = [];
  const acmmAsked = [];
  const acmmKeyboardAsked = [];
  const heroAsked = [];
  const weightAsked = [];
  const motionOpened = [];
  const motionAsked = [];
  const motionClosed = [];
  const motionConfigs = [];
  const noJsOpened = [];
  const noJsAsked = [];
  const noJsClosed = [];
  const closed = [];
  return {
    opened,
    schemeAsked,
    walkAsked,
    carouselKeyboardAsked,
    carouselAsked,
    dialogKeyboardAsked,
    dialogAsked,
    acmmAsked,
    acmmKeyboardAsked,
    heroAsked,
    weightAsked,
    motionOpened,
    motionAsked,
    motionClosed,
    motionConfigs,
    noJsOpened,
    noJsAsked,
    noJsClosed,
    closed,
    async openPage(page, viewport, engine, scheme) {
      const key = `${engine.name}:${page}@${viewport.name}:${scheme}`;
      opened.push(key);
      const behaviour = scripted[key] ?? {};
      return {
        async transferredBytes() {
          weightAsked.push(key);
          return behaviour.weight ?? cleanWeightMeasurement();
        },
        async schemeMarker() {
          schemeAsked.push(key);
          return behaviour.scheme ?? CLEAN_SCHEME_MARKERS[scheme];
        },
        async overflowMetrics() {
          return behaviour.overflow ?? { scrollWidth: viewport.width, clientWidth: viewport.width };
        },
        async focusWalk() {
          walkAsked.push(key);
          return behaviour.walk ?? cleanFocusWalk();
        },
        async carouselKeyboardFlow() {
          carouselKeyboardAsked.push(key);
          return behaviour.carouselKeyboard ?? cleanHeroCarouselKeyboardFlow();
        },
        async carouselReach() {
          carouselAsked.push(key);
          // An array scripts one behaviour per call, consumed in order, so a
          // test can fail the first measurement and pass its #578 re-measure;
          // a single object scripts every call.
          const scripted = Array.isArray(behaviour.carousel) ? behaviour.carousel.shift() : behaviour.carousel;
          return (
            scripted ?? {
              scrollable: true,
              slideCount: 9,
              current: 8,
              scrollLeft: 2208,
              maxScrollLeft: 2208,
              scrolls: 8,
            }
          );
        },
        async dialogKeyboardFlow() {
          dialogKeyboardAsked.push(key);
          return behaviour.dialogKeyboard ?? cleanDialogKeyboardFlow();
        },
        async dialogFlow() {
          dialogAsked.push(key);
          return behaviour.dialog ?? cleanDialogFlow();
        },
        async acmmTablist() {
          acmmAsked.push(key);
          return behaviour.acmm ?? cleanAcmmFlow();
        },
        async acmmKeyboardFlow() {
          acmmKeyboardAsked.push(key);
          return behaviour.acmmKeyboard ?? cleanAcmmKeyboardFlow();
        },
        async heroVisibility() {
          heroAsked.push(key);
          return behaviour.hero ?? cleanHeroFlow();
        },
        async runtimeErrors() {
          return behaviour.runtimeErrors ?? [];
        },
        async close() {
          closed.push(key);
        },
      };
    },
    async openMotionPage(page, viewport, engine, motion) {
      const key = `${engine.name}:${page}@${viewport.name}:${motion.scheme}`;
      motionOpened.push(key);
      motionConfigs.push({ key, motion });
      const behaviour = scripted[`motion:${key}`] ?? {};
      return {
        async motionFlow() {
          motionAsked.push(key);
          return behaviour.motion ?? cleanMotionFlow({ heroAssessed: motion.heroAssessed !== false, projectsAssessed: motion.projectsAssessed !== false });
        },
        async runtimeErrors() {
          return behaviour.runtimeErrors ?? [];
        },
        async close() {
          motionClosed.push(key);
        },
      };
    },
    async openNoJsPage(page, viewport, engine, scheme, noJs) {
      const key = `${engine.name}:${page}@${viewport.name}:${scheme}`;
      noJsOpened.push(key);
      const behaviour = scripted[`no-js:${key}`] ?? {};
      return {
        async noJsFlow() {
          noJsAsked.push(key);
          return behaviour.noJs ?? cleanNoJsFlow();
        },
        async overflowMetrics() {
          return behaviour.overflow ?? { scrollWidth: viewport.width, clientWidth: viewport.width };
        },
        async runtimeErrors() {
          return behaviour.runtimeErrors ?? [];
        },
        async close() {
          noJsClosed.push(key);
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

test("schemeProblems: a body computing its scheme's own palette background reports nothing, in every format a browser or token uses", () => {
  const viewport = VIEWPORTS[0];
  for (const scheme of SCHEMES) {
    assert.deepEqual(schemeProblems("index.html", viewport, scheme, CLEAN_SCHEME_MARKERS[scheme]), [], `${scheme} marker must be clean`);
  }
  // Hex shorthands and alpha-carrying rgba() normalize to the same color.
  assert.deepEqual(schemeProblems("index.html", viewport, "dark", { background: "rgb(20,17,11)", expected: "#14110B" }), []);
  assert.deepEqual(schemeProblems("index.html", viewport, "light", { background: "rgba(246, 239, 224, 1)", expected: "#f6efe0" }), []);
  assert.deepEqual(schemeProblems("index.html", viewport, "dark", { background: "rgb(17, 17, 17)", expected: "#111" }), [], "a 3-digit hex token expands to its rgb() form");
});

test("schemeProblems: a body computing the other scheme's background is the #470 shape — the emulation is not in effect", () => {
  const viewport = VIEWPORTS[2];
  // What a run reports when Playwright's colorScheme default change snaps
  // every context back to one palette: the dark combination paints the light
  // background (and vice versa), so the marker names the mismatch.
  const darkRun = schemeProblems("index.html", viewport, "dark", { background: CLEAN_SCHEME_MARKERS.light.background, expected: CLEAN_SCHEME_MARKERS.dark.expected });
  assert.equal(darkRun.length, 1);
  assert.match(darkRun[0], /index\.html at a 1280px viewport in the dark color scheme: body computes background-color rgb\(246, 239, 224\), not the dark palette's #14110b — the scheme emulation is not in effect \(the #470 shape\)/);
  const lightRun = schemeProblems("index.html", viewport, "light", { background: CLEAN_SCHEME_MARKERS.dark.background, expected: CLEAN_SCHEME_MARKERS.light.expected });
  assert.equal(lightRun.length, 1);
  assert.match(lightRun[0], /in the light color scheme: body computes background-color rgb\(20, 17, 11\), not the light palette's #f6efe0/);
});

test("schemeProblems: a value the marker step cannot read as a color is reported, not silently mismatched", () => {
  const viewport = VIEWPORTS[0];
  const unreadableComputed = schemeProblems("index.html", viewport, "dark", { background: "oklch(0.14 0.02 80)", expected: "#14110b" });
  assert.equal(unreadableComputed.length, 1);
  assert.match(unreadableComputed[0], /body computes background-color "oklch\(0\.14 0\.02 80\)", which the marker step cannot read as a color/);
  const unreadableToken = schemeProblems("index.html", viewport, "light", { background: "rgb(246, 239, 224)", expected: null });
  assert.equal(unreadableToken.length, 1);
  assert.match(unreadableToken[0], /the stylesheet's light palette token is null, not a plain hex color the marker step can compare/);
  // A driver that reports no background at all (undefined, not a string) is
  // the same unreadable-computed shape.
  const missingBackground = schemeProblems("index.html", viewport, "dark", { expected: "#14110b" });
  assert.equal(missingBackground.length, 1);
  assert.match(missingBackground[0], /body computes background-color undefined, which the marker step cannot read as a color/);
});

test("paletteBackgrounds: reads each scheme's --bg from its own :root block, and misses are null rather than guesses", () => {
  const css = "/* :root { --bg: #000000; } */\n:root { --bg: #14110b; --ink: #efe7d7; }\n@media (prefers-color-scheme: light) { :root { --bg: #f6efe0; } }\n@media (prefers-color-scheme: light) { .hero { background-image: radial-gradient(#ecdcb4 0%, transparent 62%); } }";
  assert.deepEqual(paletteBackgrounds(css), { dark: "#14110b", light: "#f6efe0" });
  // The second light block (a rule, not :root) must not be mistaken for the
  // palette, and a comment must not be mistaken for a block.
  assert.deepEqual(paletteBackgrounds(":root { --bg: #abc; }"), { dark: "#abc", light: null }, "a 3-digit hex token is read as-is");
  assert.deepEqual(paletteBackgrounds(":root { --bg: #14110b; }"), { dark: "#14110b", light: null }, "no light block leaves the light palette null");
  assert.deepEqual(paletteBackgrounds("@media (prefers-color-scheme: light) { :root { --bg: color-mix(in srgb, red, blue); } } :root { --bg: #14110b; }"), { dark: "#14110b", light: null }, "a non-hex token is null, not a guess");
  assert.deepEqual(paletteBackgrounds("/* :root { --bg: #000000; } */"), { dark: null, light: null }, "a :root that exists only in a comment is null");
  assert.deepEqual(paletteBackgrounds(":root { --bg: #14110b; }", "--ink"), { dark: null, light: null }, "the token is configurable");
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

test("attachRuntimeErrorCollectors: WebKit's unknown-sandbox-flag message is ignored for that engine only, and only that message", () => {
  const origin = "http://127.0.0.1:49152";
  const webkit = ENGINES.find((engine) => engine.name === "webkit");
  const chromium = ENGINES.find((engine) => engine.name === "chromium");
  const sandbox = consoleMessage({ url: `${origin}/index.html`, text: "Error while parsing the 'sandbox' attribute: 'allow-presentation' is an invalid sandbox flag." });
  const other = consoleMessage({ url: `${origin}/index.html`, text: "Error while parsing the 'sandbox' attribute: 'allow-bogus' is an invalid sandbox flag." });
  const webkitTab = fakeTab();
  const webkitErrors = attachRuntimeErrorCollectors(webkitTab, origin, PROJECT_SITE_PREFIXES, webkit.ignoredConsole);
  webkitTab.emit("console", sandbox);
  webkitTab.emit("console", other);
  assert.equal(webkitErrors().length, 1);
  assert.match(webkitErrors()[0], /allow-bogus/);
  const chromiumTab = fakeTab();
  const chromiumErrors = attachRuntimeErrorCollectors(chromiumTab, origin, PROJECT_SITE_PREFIXES, chromium.ignoredConsole);
  chromiumTab.emit("console", sandbox);
  assert.equal(chromiumErrors().length, 1);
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

test("engineWithheldScrolls: a scrollable track that fired no scroll is the harness shape; a scrolling, unscrollable or uncounted track is not", () => {
  // The #578 report: eleven clicks, zero scrolls, the track still where the
  // preceding steps left it.
  const withheld = { scrollable: true, slideCount: 12, current: 1, scrollLeft: 336, maxScrollLeft: 2928, scrolls: 0 };
  assert.equal(engineWithheldScrolls(withheld), true);
  assert.equal(engineWithheldScrolls({ ...withheld, scrolls: 11 }), false, "a track that scrolled reports the page, not the harness");
  assert.equal(engineWithheldScrolls({ ...withheld, scrollable: false }), false, "an unscrollable track has nothing to measure");
  assert.equal(
    engineWithheldScrolls({ scrollable: true, slideCount: 12, current: 11, scrollLeft: 2928, maxScrollLeft: 2928 }),
    false,
    "the default-motion step's reach carries no scroll count and is never flagged",
  );
});

test("carouselProblems: a count that began on the first slide keeps the plain #408 shape; one that began past it is named (#581)", () => {
  const viewport = VIEWPORTS[2];
  // The #581 false report's shape, now carrying the start/reset evidence the
  // step records: nine scrolls fired and the count verifiably from the first
  // slide — a short reach is then the page's own regression, and the problem
  // stands exactly as before, no softer.
  const counted = { scrollable: true, slideCount: 12, current: 1, scrollLeft: 336, maxScrollLeft: 2928, scrolls: 9, startCurrent: 1, startScrollLeft: 336, resetCurrent: 0, resetScrollLeft: 0 };
  const problems = carouselProblems("projects/index.html", viewport, counted);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /current slide is 1, never the last \(11\) — the carousel cannot reach its last slides \(the #408 shape\)$/);
  // A count the first-dot reset could not put on the first slide says so, so
  // the red log itself carries where the count began.
  const unreset = carouselProblems("projects/index.html", viewport, { ...counted, resetCurrent: 3, resetScrollLeft: 1008 });
  assert.match(unreset[0], /the count began on slide 4, not the first, so the reset to the first slide did not take \(#581\)/);
  // Reports without the fields (the default-motion step's reach, which
  // measures no first-slide count) keep the plain message.
  assert.doesNotMatch(
    carouselProblems("projects/index.html", viewport, { scrollable: true, slideCount: 12, current: 6, scrollLeft: 2016, maxScrollLeft: 2928, scrolls: 7 })[0],
    /the count began on/,
  );
  // A script that never booted marks no slide current at all: the reset
  // recorded that too, and the problem names the unread slide rather than a
  // bogus "slide 0".
  const dead = carouselProblems("projects/index.html", viewport, { ...counted, current: -1, resetCurrent: -1 });
  assert.match(dead[0], /current slide is -1, never the last \(11\) — the carousel cannot reach its last slides \(the #408 shape\)$/);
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

test("acmmProblems: a clean activation reports nothing", () => {
  assert.deepEqual(acmmProblems(ACMM.page, VIEWPORTS[0], cleanAcmmFlow()), []);
  // A tolerance lets a slow opacity transition pass without excusing a break.
  assert.deepEqual(acmmProblems(ACMM.page, VIEWPORTS[0], cleanAcmmFlow({ activeOpacity: 0.995, previousOpacity: 0.005 })), []);
});

test("acmmProblems: a tab click that never activates is the #216 dead-opener shape, and nothing downstream is asserted", () => {
  const problems = acmmProblems(ACMM.page, VIEWPORTS[2], cleanAcmmFlow({ activated: false }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /index\.html at a 1280px viewport: clicking level 4's tab does not activate its panel/);
  assert.match(problems[0], /#216/);
});

test("acmmProblems: an activated panel with no visible box or no full opacity is the silent CSS-composition break no stub-DOM gate can catch", () => {
  const viewport = VIEWPORTS[0];
  const invisible = acmmProblems(ACMM.page, viewport, cleanAcmmFlow({ activeBox: { width: 0, height: 0 } }));
  assert.equal(invisible.length, 1);
  assert.match(invisible[0], /the activated ACMM panel renders into a 0x0px box, so the level's detail content is not visible/);
  assert.match(invisible[0], /#451/);
  const transparent = acmmProblems(ACMM.page, viewport, cleanAcmmFlow({ activeOpacity: 0 }));
  assert.equal(transparent.length, 1);
  assert.match(transparent[0], /computes opacity 0, not 1 — the \.js \.level-detail\.is-active reveal rule is broken or shadowed/);
  // A display:none panel reports NaN opacity; the box already caught it, but
  // the opacity verdict must not throw on the parsed float either.
  assert.match(acmmProblems(ACMM.page, viewport, cleanAcmmFlow({ activeOpacity: Number.NaN }))[0], /computes opacity NaN/);
});

test("acmmProblems: an active panel that cannot be clicked, or a previous panel that stays visible or clickable, is reported", () => {
  const viewport = VIEWPORTS[2];
  const dead = acmmProblems(ACMM.page, viewport, cleanAcmmFlow({ activePointerEvents: "none" }));
  assert.equal(dead.length, 1);
  assert.match(dead[0], /computes pointer-events "none", not "auto" — its links cannot be clicked/);
  const stillVisible = acmmProblems(ACMM.page, viewport, cleanAcmmFlow({ previousOpacity: 1 }));
  assert.equal(stillVisible.length, 1);
  assert.match(stillVisible[0], /the previously active ACMM panel still computes opacity 1, not 0 — two detail panels are visible at once/);
  const stillClickable = acmmProblems(ACMM.page, viewport, cleanAcmmFlow({ previousPointerEvents: "auto" }));
  assert.equal(stillClickable.length, 1);
  assert.match(stillClickable[0], /the previously active ACMM panel still computes pointer-events "auto", not "none" — it swallows clicks meant for the active panel/);
  // Every broken part of the contract is reported together.
  assert.equal(acmmProblems(ACMM.page, viewport, cleanAcmmFlow({ previousOpacity: 1, previousPointerEvents: "auto" })).length, 2);
});

test("acmmProblems: selectors the markup no longer carries are named, and nothing else is asserted", () => {
  const problems = acmmProblems(ACMM.page, VIEWPORTS[0], cleanAcmmFlow({ missing: ["[data-acmm-panel]"] }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /the markup no longer carries \[data-acmm-panel\]/);
});

test("heroProblems: exactly one visible slide after load reports nothing", () => {
  assert.deepEqual(heroProblems(HERO.page, VIEWPORTS[0], cleanHeroFlow()), []);
});

test("heroProblems: a hero that never activated shows no slide; a broken hidden/inert contract shows several", () => {
  const viewport = VIEWPORTS[2];
  const dead = heroProblems(HERO.page, viewport, cleanHeroFlow({ visible: [] }));
  assert.equal(dead.length, 1);
  assert.match(dead[0], /index\.html at a 1280px viewport: no hero slide lays out at a visible size after load \(4 slides, none visible\)/);
  assert.match(dead[0], /#451/);
  const stacked = heroProblems(HERO.page, viewport, cleanHeroFlow({ visible: [{ index: 0, width: 1280, height: 420 }, { index: 2, width: 1280, height: 420 }] }));
  assert.equal(stacked.length, 1);
  assert.match(stacked[0], /2 hero slides are visible at once \(slide numbers 1, 3\)/);
  const boxed = heroProblems(HERO.page, viewport, cleanHeroFlow({ visible: [{ index: 0, width: 0, height: 0 }] }));
  assert.equal(boxed.length, 1);
  assert.match(boxed[0], /the current hero slide renders into a 0x0px box, so the hero is not visible at a real size/);
});

test("heroProblems: selectors the markup no longer carries are named", () => {
  const problems = heroProblems(HERO.page, VIEWPORTS[0], cleanHeroFlow({ missing: ["[data-hero-carousel]"] }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /the markup no longer carries \[data-hero-carousel\]/);
});

test("firstLoadBudgetProblems: a front door whose own first-load bytes fit the budget minus the sibling allowance reports nothing", () => {
  assert.deepEqual(firstLoadBudgetProblems(WEIGHT.page, VIEWPORTS[2], cleanWeightMeasurement()), []);
  // The ceiling is inclusive: the measured bytes may equal the budget minus
  // the allowance exactly, and the request list is never asserted.
  assert.deepEqual(firstLoadBudgetProblems(WEIGHT.page, VIEWPORTS[2], cleanWeightMeasurement({ bytes: WEIGHT.budgetBytes - WEIGHT.siblingBudgetBytes })), []);
});

test("firstLoadBudgetProblems: own first-load bytes that, with the sibling iframe's allowance, exceed the budget are the #633 shape", () => {
  const problems = firstLoadBudgetProblems(WEIGHT.page, VIEWPORTS[2], cleanWeightMeasurement({ bytes: WEIGHT.budgetBytes - WEIGHT.siblingBudgetBytes + 1 }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], new RegExp(`^index\\.html at a 1280px viewport: the front door's first load transferred ${WEIGHT.budgetBytes - WEIGHT.siblingBudgetBytes + 1} bytes of this site's own resources, which with the ${WEIGHT.siblingBudgetBytes}-byte allowance for the sibling-served software-factory iframe exceeds the ${WEIGHT.budgetBytes}-byte first-load budget pinned in scripts/viewport-layout_weight\\.mjs \\(#633\\)`));
});

test("firstLoadBudgetProblems: a measurement it cannot read as a byte count is reported, not silently passed", () => {
  const missing = firstLoadBudgetProblems(WEIGHT.page, VIEWPORTS[2], { bytes: undefined, requests: [] });
  assert.equal(missing.length, 1);
  assert.match(missing[0], /the first-load weight step read undefined bytes, not a byte count it can compare against the budget/);
  const negative = firstLoadBudgetProblems(WEIGHT.page, VIEWPORTS[2], cleanWeightMeasurement({ bytes: -1 }));
  assert.equal(negative.length, 1);
  assert.match(negative[0], /the first-load weight step read -1 bytes, not a byte count it can compare against the budget/);
});

test("WEIGHT: pinned to the front door at one width, with a budget that reserves the sibling iframe's allowance", () => {
  assert.equal(WEIGHT.page, "index.html", "the budget guards the front door, the page every visitor loads first");
  assert.deepEqual(WEIGHT.viewportNames, ["desktop"]);
  assert.ok(VIEWPORTS.some((viewport) => viewport.name === WEIGHT.viewportNames[0]), "the weight step's viewport name must be one the matrix renders");
  assert.ok(WEIGHT.budgetBytes > WEIGHT.siblingBudgetBytes, "the budget must leave room for this site's own bytes after the sibling iframe's allowance");
  assert.ok(PAGES.includes(WEIGHT.page), "the weight step's page must be one the matrix renders");
});

test("motionProblems: a clean default-motion flow reports nothing", () => {
  assert.deepEqual(motionProblems(MOTION.page, VIEWPORTS[2], cleanMotionFlow()), []);
});

test("motionProblems: an emulation that did not take effect is the #470 shape one dimension over", () => {
  const problems = motionProblems(MOTION.page, VIEWPORTS[2], cleanMotionFlow({ emulated: false }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /index\.html at a 1280px viewport in the dark color scheme under default motion: matchMedia\("\(prefers-reduced-motion: reduce\)"\) still matches — the motion emulation is not in effect/);
  assert.match(problems[0], /#470/);
});

test("motionProblems: a hero that never auto-advances is the #491 shape, and its pause flags are not piled on", () => {
  const viewport = VIEWPORTS[2];
  const dead = motionProblems(MOTION.page, viewport, cleanMotionFlow({ heroAdvances: 0 }));
  assert.equal(dead.length, 1);
  assert.match(dead[0], /the hero carousel did not auto-advance within 12000ms — auto-advance never fires under default motion \(the #491 shape\)/);
  // A dead timer has nothing to pause or resume, so the unmeasurable flags
  // must not bury the dead-timer verdict under follow-on failures.
  assert.deepEqual(motionProblems(MOTION.page, viewport, cleanMotionFlow({ heroAdvances: 0, heroHeldOnHover: false, heroResumedAfterHover: false })), dead);
});

test("motionProblems: a hero that double-fires, or whose current slide cannot be read, is reported", () => {
  const viewport = VIEWPORTS[2];
  const double = motionProblems(MOTION.page, viewport, cleanMotionFlow({ heroAdvances: 2 }));
  assert.equal(double.length, 1);
  assert.match(double[0], /the hero carousel advanced 2 slides within one interval — auto-advance double-fires under default motion/);
  const unreadable = motionProblems(MOTION.page, viewport, cleanMotionFlow({ heroAdvances: -1 }));
  assert.equal(unreadable.length, 1);
  assert.match(unreadable[0], /the default-motion step cannot read the hero's current slide \(-1\), so auto-advance cannot be measured/);
});

test("motionProblems: a carousel that advances while the pointer is inside, or never resumes after it leaves, is the #271/#210 shape", () => {
  const viewport = VIEWPORTS[2];
  const heroHover = motionProblems(MOTION.page, viewport, cleanMotionFlow({ heroHeldOnHover: false }));
  assert.equal(heroHover.length, 1);
  assert.match(heroHover[0], /the hero carousel advanced while the pointer was inside it — auto-advance does not pause on hover \(the #271 shape\)/);
  const projectsHover = motionProblems(MOTION.page, viewport, cleanMotionFlow({ projectsHeldOnHover: false }));
  assert.equal(projectsHover.length, 1);
  assert.match(projectsHover[0], /the projects carousel advanced while the pointer was inside its controls — auto-advance does not pause on hover/);
  const heroStuck = motionProblems(MOTION.page, viewport, cleanMotionFlow({ heroResumedAfterHover: false }));
  assert.equal(heroStuck.length, 1);
  assert.match(heroStuck[0], /the hero carousel did not resume auto-advance within 12000ms of the pointer leaving — rotation stays paused after hover \(the #210 shape\)/);
  const projectsStuck = motionProblems(MOTION.page, viewport, cleanMotionFlow({ projectsResumedAfterHover: false }));
  assert.equal(projectsStuck.length, 1);
  assert.match(projectsStuck[0], /the projects carousel did not resume auto-advance within 12000ms of the pointer leaving/);
});

test("motionProblems: a track that cannot reach its last slides under real smooth scrolling is the #408 shape, and selectors are named", () => {
  const viewport = VIEWPORTS[2];
  const stuck = motionProblems(MOTION.page, viewport, cleanMotionFlow({ reach: { scrollable: true, slideCount: 12, current: 9, scrollLeft: 1920, maxScrollLeft: 2208 } }));
  assert.equal(stuck.length, 2);
  assert.match(stuck[0], /after clicking Next through every slide the current slide is 9, never the last \(11\)/);
  assert.match(stuck[1], /stopped at 1920px of its 2208px maximum scroll/);
  const missing = motionProblems(MOTION.page, viewport, cleanMotionFlow({ missing: ["[data-carousel-controls]"] }));
  assert.equal(missing.length, 1);
  assert.match(missing[0], /the markup no longer carries \[data-carousel-controls\] — the default-motion step cannot run/);
});

test("motionProblems: the projects page is assessed without the hero, whose unmeasured flags are not asserted (#517)", () => {
  const viewport = VIEWPORTS[2];
  const projectsOnly = cleanMotionFlow({ heroAssessed: false, heroAdvances: -1, heroHeldOnHover: false, heroResumedAfterHover: false });
  assert.deepEqual(motionProblems(MOTION.projectsPage, viewport, projectsOnly), []);
  const stuck = motionProblems(MOTION.projectsPage, viewport, { ...projectsOnly, projectsHeldOnHover: false });
  assert.equal(stuck.length, 1);
  assert.match(stuck[0], /^projects\/index\.html at a 1280px viewport .*the projects carousel advanced while the pointer was inside its controls/);
});

test("motionProblems: an engine that cannot perform the smooth scroll assesses the hero only — its unmeasured projects flags and reach are not asserted", () => {
  // The headless-Firefox shape (#491): the projects track never moves, so the
  // step measures nothing there and the verdicts must not invent failures.
  const viewport = VIEWPORTS[2];
  const unassessed = cleanMotionFlow({ projectsAssessed: false, projectsHeldOnHover: false, projectsResumedAfterHover: false, reach: null });
  assert.deepEqual(motionProblems(MOTION.page, viewport, unassessed), []);
  // A broken hero is still reported on such an engine.
  const deadHero = motionProblems(MOTION.page, viewport, cleanMotionFlow({ projectsAssessed: false, heroAdvances: 0 }));
  assert.equal(deadHero.length, 1);
  assert.match(deadHero[0], /the hero carousel did not auto-advance within 12000ms/);
});

test("noJsProblems: a clean no-JavaScript flow reports nothing on every rendered page", () => {
  for (const page of PAGES) {
    assert.deepEqual(noJsProblems(page, VIEWPORTS[0], cleanNoJsFlow()), [], `${page} must be clean`);
  }
});

test("noJsProblems: an html element that lost the no-js class is the #489 shape — the class toggle ran, so the render is not the fallback state", () => {
  const problems = noJsProblems(NO_JS.heroPage, VIEWPORTS[2], cleanNoJsFlow({ keptNoJs: false, htmlClasses: "js" }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /index\.html at a 1280px viewport without JavaScript: documentElement carries "js", not the no-js class — the JavaScript class toggle ran anyway, so this is not the no-JavaScript state/);
  assert.match(problems[0], /#489/);
  // A page outside classPages ships no class and no toggle — 404.html carries
  // no scripts at all, so there is no JavaScript state to fall back from and
  // no marker to assert.
  assert.deepEqual(noJsProblems("404.html", VIEWPORTS[0], cleanNoJsFlow({ keptNoJs: false, htmlClasses: "" })), [], "a page outside NO_JS.classPages has no class marker to assert");
});

test("noJsProblems: a fallback hero that shows no slide, several slides, not its first, or a zero-size one is reported", () => {
  const viewport = VIEWPORTS[2];
  const dead = noJsProblems(NO_JS.heroPage, viewport, cleanNoJsFlow({ heroVisible: [] }));
  assert.equal(dead.length, 1);
  assert.match(dead[0], /0 of 4 hero slides lay out at a visible size without JavaScript \(slide numbers none\) — the \.no-js \.hero-slide:not\(:first-child\) rule is broken/);
  const all = noJsProblems(NO_JS.heroPage, viewport, cleanNoJsFlow({ heroVisible: [{ index: 0, width: 1280, height: 420 }, { index: 1, width: 1280, height: 420 }, { index: 2, width: 1280, height: 420 }, { index: 3, width: 1280, height: 420 }] }));
  assert.equal(all.length, 1);
  assert.match(all[0], /4 of 4 hero slides lay out at a visible size without JavaScript \(slide numbers 1, 2, 3, 4\)/);
  const notFirst = noJsProblems(NO_JS.heroPage, viewport, cleanNoJsFlow({ heroVisible: [{ index: 2, width: 1280, height: 420 }] }));
  assert.equal(notFirst.length, 1);
  assert.match(notFirst[0], /1 of 4 hero slides lay out at a visible size without JavaScript \(slide numbers 3\)/);
  const boxed = noJsProblems(NO_JS.heroPage, viewport, cleanNoJsFlow({ heroVisible: [{ index: 0, width: 0, height: 0 }] }));
  assert.equal(boxed.length, 1);
  assert.match(boxed[0], /the first hero slide renders into a 0x0px box without JavaScript, so the fallback hero is not visible at a real size/);
});

test("noJsProblems: hero controls or story openers that render without JavaScript are the #216 dead-control shape", () => {
  const controls = noJsProblems(NO_JS.heroPage, VIEWPORTS[0], cleanNoJsFlow({ heroControlsVisible: 1 }));
  assert.equal(controls.length, 1);
  assert.match(controls[0], /1 of 1 hero control cluster\(s\) render without JavaScript — the \.no-js \.hero-controls rule no longer hides the carousel's dead controls/);
  assert.match(controls[0], /#216/);
  const openers = noJsProblems(NO_JS.storyPage, VIEWPORTS[0], cleanNoJsFlow({ storyOpenerVisible: 2 }));
  assert.equal(openers.length, 1);
  assert.match(openers[0], /stories\/index\.html at a 320px viewport without JavaScript: 2 of 2 story opener\(s\) render without JavaScript — the \.no-js \[data-story-open\] rule no longer hides them/);
  assert.match(openers[0], /#216/);
});

test("noJsProblems: level panels that hide or overlap without JavaScript are reported — the fallback ladder must stack them all", () => {
  const viewport = VIEWPORTS[2];
  const hidden = noJsProblems(NO_JS.levelsPage, viewport, cleanNoJsFlow({ panelVisible: 1 }));
  assert.equal(hidden.length, 1);
  assert.match(hidden[0], /only 1 of 6 ACMM level panels lay out at a visible size without JavaScript — the fallback ladder must show every level's detail stacked/);
  const overlapping = noJsProblems(NO_JS.levelsPage, viewport, cleanNoJsFlow({ panelsOverlap: true }));
  assert.equal(overlapping.length, 1);
  assert.match(overlapping[0], /the ACMM level panels overlap each other without JavaScript — the \.js-scoped stacked-panel composition leaked out of its scope/);
  assert.match(overlapping[0], /#489/);
});

test("noJsProblems: selectors the markup no longer carries are named, and nothing else is asserted", () => {
  const viewport = VIEWPORTS[0];
  const hero = noJsProblems(NO_JS.heroPage, viewport, cleanNoJsFlow({ heroSlideCount: 0, heroVisible: [] }));
  assert.equal(hero.length, 1);
  assert.match(hero[0], /the markup no longer carries \[data-hero-slide\] — the no-JavaScript step cannot run/);
  const controls = noJsProblems(NO_JS.heroPage, viewport, cleanNoJsFlow({ heroControlsCount: 0 }));
  assert.equal(controls.length, 1);
  assert.match(controls[0], /the markup no longer carries \.hero-controls — the no-JavaScript step cannot run/);
  const openers = noJsProblems(NO_JS.storyPage, viewport, cleanNoJsFlow({ storyOpenerCount: 0 }));
  assert.equal(openers.length, 1);
  assert.match(openers[0], /the markup no longer carries \[data-story-open\] — the no-JavaScript step cannot run/);
  const panels = noJsProblems(NO_JS.levelsPage, viewport, cleanNoJsFlow({ panelCount: 0, panelVisible: 0 }));
  assert.equal(panels.length, 1);
  assert.match(panels[0], /the markup no longer carries \[data-acmm-panel\] — the no-JavaScript step cannot run/);
});

test("focusVisibilityProblems: a walk where every keyboard-focused control shows an indication reports nothing, in every shape the browsers report", () => {
  const viewport = VIEWPORTS[0];
  assert.deepEqual(focusVisibilityProblems("index.html", viewport, cleanFocusWalk()), []);
  // The three real shapes: the shared :focus-visible rule (2px solid), the
  // shadow rings (dots, ACMM cards — outline none, box-shadow set) and the
  // UA default ring 404.html's unstyled links get (1px auto).
  assert.deepEqual(focusVisibilityProblems("404.html", viewport, { landings: [{ label: "a", outlineWidth: "1px", outlineStyle: "auto", boxShadow: "none" }] }), []);
  assert.deepEqual(focusVisibilityProblems("index.html", viewport, { landings: [{ label: "button.dot", outlineWidth: "0px", outlineStyle: "none", boxShadow: "0px 0px 0px 5px rgb(224, 163, 58)" }] }), []);
});

test("focusVisibilityProblems: a keyboard-focused control with no outline and no box-shadow is the #506 shape — a focus-style regression no stub-DOM gate can see", () => {
  const viewport = VIEWPORTS[2];
  const invisible = focusVisibilityProblems("index.html", viewport, cleanFocusWalk({ landings: [visibleLanding(), { label: "a.skip", outlineWidth: "0px", outlineStyle: "none", boxShadow: "none" }] }));
  assert.equal(invisible.length, 1);
  assert.match(invisible[0], /index\.html at a 1280px viewport: a\.skip shows no visible focus indication when keyboard-focused \(outline "0px" "none", no box-shadow\) — the focus styles are broken \(the #506 shape\)/);
  // An outline style of none with a width the browser still reports (the
  // `outline: none` regression) and an unparseable width are both invisible;
  // a width that parses above zero with a non-none style is not.
  assert.equal(focusVisibilityProblems("index.html", viewport, { landings: [{ label: "a", outlineWidth: "3px", outlineStyle: "none", boxShadow: "none" }] }).length, 1, "outline-style none means no ring however wide");
  assert.equal(focusVisibilityProblems("index.html", viewport, { landings: [{ label: "a", outlineWidth: "medium", outlineStyle: "solid", boxShadow: "none" }] }).length, 1, "a width parseFloat cannot read is not a ring");
});

test("focusVisibilityProblems: a walk that reaches no focusable control at all is the keyboard-dead shape", () => {
  const problems = focusVisibilityProblems("index.html", VIEWPORTS[0], { landings: [] });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /index\.html at a 320px viewport: Tab reaches no focusable control — the page is keyboard-dead \(the #506 shape\)/);
});

test("dialogKeyboardProblems: a clean keyboard flow reports nothing", () => {
  assert.deepEqual(dialogKeyboardProblems(STORY_DIALOG.page, VIEWPORTS[0], cleanDialogKeyboardFlow()), []);
});

test("dialogKeyboardProblems: a dialog that never opens is the #216 dead-opener shape, and nothing downstream is asserted", () => {
  const problems = dialogKeyboardProblems(STORY_DIALOG.page, VIEWPORTS[1], cleanDialogKeyboardFlow({ opened: false, focusedOnOpen: false, leaked: [1, 2], wrappedForward: false, escapeClosed: false }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /stories\/index\.html at a 768px viewport: clicking \[data-story-open\] does not open the story dialog — the keyboard step cannot run/);
  assert.match(problems[0], /#216/);
});

test("dialogKeyboardProblems: a broken focus-on-open contract, a leaking trap and broken wraps are each reported", () => {
  const viewport = VIEWPORTS[2];
  const unfocused = dialogKeyboardProblems(STORY_DIALOG.page, viewport, cleanDialogKeyboardFlow({ focusedOnOpen: false }));
  assert.equal(unfocused.length, 1);
  assert.match(unfocused[0], /opening the story dialog does not focus #story-name — the focus-on-open contract is broken/);
  const leaking = dialogKeyboardProblems(STORY_DIALOG.page, viewport, cleanDialogKeyboardFlow({ leaked: [4, 5] }));
  assert.equal(leaking.length, 2);
  assert.match(leaking[0], /Tab 4 moves focus outside the open story dialog — the focus trap is broken/);
  assert.match(leaking[1], /Tab 5 moves focus outside the open story dialog/);
  const forward = dialogKeyboardProblems(STORY_DIALOG.page, viewport, cleanDialogKeyboardFlow({ wrappedForward: false }));
  assert.equal(forward.length, 1);
  assert.match(forward[0], /Tab from the dialog's last focusable control does not wrap to its first — the trap's forward wrap is broken/);
  const backward = dialogKeyboardProblems(STORY_DIALOG.page, viewport, cleanDialogKeyboardFlow({ wrappedBackward: false }));
  assert.equal(backward.length, 1);
  assert.match(backward[0], /Shift\+Tab from the dialog's first focusable control does not wrap to its last — the trap's backward wrap is broken/);
});

test("dialogKeyboardProblems: an in-dialog landing without visible focus, an Escape that does not close and focus that does not return are each reported", () => {
  const viewport = VIEWPORTS[0];
  const invisible = dialogKeyboardProblems(STORY_DIALOG.page, viewport, cleanDialogKeyboardFlow({ landings: [visibleLanding({ label: "input#story-profile", outlineWidth: "0px", outlineStyle: "none" })] }));
  assert.equal(invisible.length, 1);
  assert.match(invisible[0], /input#story-profile shows no visible focus indication when keyboard-focused/);
  const escape = dialogKeyboardProblems(STORY_DIALOG.page, viewport, cleanDialogKeyboardFlow({ escapeClosed: false }));
  assert.equal(escape.length, 1);
  assert.match(escape[0], /Escape does not close the story dialog/);
  const restore = dialogKeyboardProblems(STORY_DIALOG.page, viewport, cleanDialogKeyboardFlow({ focusRestored: false }));
  assert.equal(restore.length, 1);
  assert.match(restore[0], /focus does not return to \[data-story-open\] after Escape closes the dialog — the opener is not re-focused/);
});

test("dialogKeyboardProblems: selectors the markup no longer carries are named, and nothing else is asserted", () => {
  const problems = dialogKeyboardProblems(STORY_DIALOG.page, VIEWPORTS[0], cleanDialogKeyboardFlow({ missing: ["#story-dialog"] }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /the markup no longer carries #story-dialog — the keyboard dialog step cannot run/);
});

test("dialogKeyboardProblems: a driver that reports no leak list and no landings reports nothing, rather than throwing", () => {
  // A dialog whose focusable ring is empty (a dialog that never laid out its
  // controls) walks nothing: no presses, no leaks, no landings — the verdicts
  // must treat the missing lists as empty, not crash on them.
  const minimal = { missing: [], opened: true, focusedOnOpen: true, wrappedForward: true, wrappedBackward: true, escapeClosed: true, focusRestored: true };
  assert.deepEqual(dialogKeyboardProblems(STORY_DIALOG.page, VIEWPORTS[0], minimal), []);
});

test("acmmKeyboardProblems: a clean keyboard flow reports nothing", () => {
  assert.deepEqual(acmmKeyboardProblems(ACMM.page, VIEWPORTS[0], cleanAcmmKeyboardFlow()), []);
});

test("acmmKeyboardProblems: a tablist Tab never reaches is the #506 shape, and nothing downstream is asserted", () => {
  const problems = acmmKeyboardProblems(ACMM.page, VIEWPORTS[2], cleanAcmmKeyboardFlow({ reached: false, tabs: 60, focus: null, arrowMoved: false, entered: null }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /index\.html at a 1280px viewport: Tab never reaches an ACMM level button within 60 presses — the tablist is not keyboard-reachable \(the #506 shape\)/);
});

test("acmmKeyboardProblems: a reached tab without visible focus, an ArrowRight that moves neither selection nor focus, and an Enter that activates nothing are each reported", () => {
  const viewport = VIEWPORTS[0];
  const invisible = acmmKeyboardProblems(ACMM.page, viewport, cleanAcmmKeyboardFlow({ focus: { label: "button#acmm-tab-1.acmm-card", outlineWidth: "0px", outlineStyle: "none", boxShadow: "none" } }));
  assert.equal(invisible.length, 1);
  assert.match(invisible[0], /button#acmm-tab-1\.acmm-card shows no visible focus indication when keyboard-focused/);
  const arrows = acmmKeyboardProblems(ACMM.page, viewport, cleanAcmmKeyboardFlow({ arrowMoved: false, arrowFocused: false }));
  assert.equal(arrows.length, 2);
  assert.match(arrows[0], /ArrowRight on a level button does not move the tablist's selection — the tablist's keyboard navigation is broken/);
  assert.match(arrows[1], /ArrowRight does not move focus to the newly selected level button — the roving tabindex is broken/);
  const unselected = acmmKeyboardProblems(ACMM.page, viewport, cleanAcmmKeyboardFlow({ entered: { selected: false, panelActive: true, panelHidden: "false" } }));
  assert.equal(unselected.length, 1);
  assert.match(unselected[0], /Enter on a level button does not select it — the tablist cannot be activated from the keyboard/);
  const deadPanel = acmmKeyboardProblems(ACMM.page, viewport, cleanAcmmKeyboardFlow({ entered: { selected: true, panelActive: false, panelHidden: "true" } }));
  assert.equal(deadPanel.length, 1);
  assert.match(deadPanel[0], /Enter on a level button does not reveal its detail panel — the tablist cannot be activated from the keyboard \(the #506 shape\)/);
});

test("acmmKeyboardProblems: selectors the markup no longer carries are named, and nothing else is asserted", () => {
  const problems = acmmKeyboardProblems(ACMM.page, VIEWPORTS[0], cleanAcmmKeyboardFlow({ missing: ["[data-acmm-tab]"] }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /the markup no longer carries \[data-acmm-tab\] — the ACMM keyboard step cannot run/);
});

test("carouselKeyboardProblems: a clean hero flow reports nothing, and the defaults are the hero config's", () => {
  // Called with no config: the default parameter must be CAROUSEL_KEYBOARD.hero.
  assert.deepEqual(carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, VIEWPORTS[0], cleanHeroCarouselKeyboardFlow()), []);
});

test("carouselKeyboardProblems: a clean projects flow reports nothing — Space on the Next button advancing one more slide", () => {
  assert.deepEqual(carouselKeyboardProblems(CAROUSEL_KEYBOARD.projects.page, VIEWPORTS[2], cleanProjectsCarouselKeyboardFlow(), CAROUSEL_KEYBOARD.projects), []);
});

test("carouselKeyboardProblems: a Next button Tab never reaches is the #621 shape, and nothing downstream is asserted", () => {
  const hero = carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, VIEWPORTS[2], cleanHeroCarouselKeyboardFlow({ enter: { reached: false, tabs: 48, focus: null, before: -1, after: -1 }, space: { reached: false, tabs: 0, focus: null, index: -1, before: -1, after: -1 } }));
  assert.equal(hero.length, 1);
  assert.match(hero[0], /index\.html at a 1280px viewport: Tab never reaches the carousel's Next button within 48 presses — the carousel controls are not keyboard-reachable \(the #621 shape\)/);
  const projects = carouselKeyboardProblems(CAROUSEL_KEYBOARD.projects.page, VIEWPORTS[2], cleanProjectsCarouselKeyboardFlow({ enter: { reached: false, tabs: 48, focus: null, before: -1, after: -1 }, space: { reached: false, tabs: 0, focus: null, index: -1, before: -1, after: -1 } }), CAROUSEL_KEYBOARD.projects);
  assert.equal(projects.length, 1);
  assert.match(projects[0], /^projects\/index\.html at a 1280px viewport: Tab never reaches the carousel's Next button/);
});

test("carouselKeyboardProblems: an Enter that does not advance, a Space that does not activate, and a dead script are each reported", () => {
  const viewport = VIEWPORTS[0];
  // Enter leaves the carousel where it was: the button is not keyboard-activatable.
  const deadEnter = carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, viewport, cleanHeroCarouselKeyboardFlow({ enter: { reached: true, tabs: 21, focus: visibleLanding({ label: "button.hero-btn" }), before: 1, after: 1 } }));
  assert.equal(deadEnter.length, 1);
  assert.match(deadEnter[0], /Enter on the carousel's Next button leaves the carousel on slide 2 of 4, not the next slide — the button is not keyboard-activatable \(the #621 shape\)/);
  // Enter wraps past the last slide modulo the slide count, so a wrap-around pass is clean.
  assert.deepEqual(carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, viewport, cleanHeroCarouselKeyboardFlow({ enter: { reached: true, tabs: 21, focus: visibleLanding({ label: "button.hero-btn" }), before: 3, after: 0 } })), [], "Enter from the last slide must wrap to the first");
  // Space on a dot that does not select the dot's slide.
  const deadDot = carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, viewport, cleanHeroCarouselKeyboardFlow({ space: { reached: true, tabs: 19, focus: visibleLanding({ label: "button.hero-dot" }), index: 1, before: 0, after: 0 } }));
  assert.equal(deadDot.length, 1);
  assert.match(deadDot[0], /Space on the dot for slide 2 leaves the carousel on slide 1 of 4, not that dot's slide — the dot is not keyboard-activatable \(the #621 shape\)/);
  // Space on the projects Next button that does not advance.
  const deadSpace = carouselKeyboardProblems(CAROUSEL_KEYBOARD.projects.page, viewport, cleanProjectsCarouselKeyboardFlow({ space: { reached: true, tabs: 15, focus: visibleLanding({ label: "button.car-btn" }), index: -1, before: 4, after: 4 } }), CAROUSEL_KEYBOARD.projects);
  assert.equal(deadSpace.length, 1);
  assert.match(deadSpace[0], /Space on the carousel's Next button leaves the carousel on slide 5 of 12, not the next slide — Space does not activate the button \(the #621 shape\)/);
  // A script that never booted marks no slide current: named as the #451 shape.
  const deadScript = carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, viewport, cleanHeroCarouselKeyboardFlow({ enter: { reached: true, tabs: 21, focus: visibleLanding({ label: "button.hero-btn" }), before: -1, after: -1 } }));
  assert.equal(deadScript.length, 1);
  assert.match(deadScript[0], /the carousel marks no slide current before Enter — its script never booted \(the #451 shape\)/);
  const deadScriptSpace = carouselKeyboardProblems(CAROUSEL_KEYBOARD.projects.page, viewport, cleanProjectsCarouselKeyboardFlow({ space: { reached: true, tabs: 15, focus: visibleLanding({ label: "button.car-btn" }), index: -1, before: -1, after: -1 } }), CAROUSEL_KEYBOARD.projects);
  assert.equal(deadScriptSpace.length, 1);
  assert.match(deadScriptSpace[0], /the carousel marks no slide current before Space — its script never booted \(the #451 shape\)/);
});

test("carouselKeyboardProblems: a reached control without visible focus, and a Space target Tab never reaches, are each reported", () => {
  const viewport = VIEWPORTS[2];
  const invisible = carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, viewport, cleanHeroCarouselKeyboardFlow({ enter: { reached: true, tabs: 21, focus: { label: "button.hero-btn", outlineWidth: "0px", outlineStyle: "none", boxShadow: "none" }, before: 1, after: 2 } }));
  assert.equal(invisible.length, 1);
  assert.match(invisible[0], /button\.hero-btn shows no visible focus indication when keyboard-focused/);
  const invisibleDot = carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, viewport, cleanHeroCarouselKeyboardFlow({ space: { reached: true, tabs: 19, focus: { label: "button.hero-dot", outlineWidth: "0px", outlineStyle: "none", boxShadow: "none" }, index: 1, before: 0, after: 1 } }));
  assert.equal(invisibleDot.length, 1);
  assert.match(invisibleDot[0], /button\.hero-dot shows no visible focus indication when keyboard-focused/);
  // A Space target the walk never reached names the target per config: a dot
  // on the hero, the Next button on projects.
  const noDot = carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, viewport, cleanHeroCarouselKeyboardFlow({ space: { reached: false, tabs: 0, focus: null, index: -1, before: -1, after: -1 } }));
  assert.equal(noDot.length, 1);
  assert.match(noDot[0], /Tab never reaches a slide dot within 48 presses — the carousel's Space activation cannot be measured \(the #621 shape\)/);
  const noButton = carouselKeyboardProblems(CAROUSEL_KEYBOARD.projects.page, viewport, cleanProjectsCarouselKeyboardFlow({ space: undefined }), CAROUSEL_KEYBOARD.projects);
  assert.equal(noButton.length, 1);
  assert.match(noButton[0], /Tab never reaches the carousel's Next button within 48 presses — the carousel's Space activation cannot be measured/);
  // A flow with no phases at all reports the reachability break rather than
  // throwing on the missing enter and space objects.
  const bare = carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, viewport, { missing: [], slideCount: 4 });
  assert.equal(bare.length, 1);
  assert.match(bare[0], /Tab never reaches the carousel's Next button/);
});

test("carouselKeyboardProblems: selectors the markup no longer carries are named, and nothing else is asserted", () => {
  const problems = carouselKeyboardProblems(CAROUSEL_KEYBOARD.hero.page, VIEWPORTS[0], cleanHeroCarouselKeyboardFlow({ missing: ["[data-hero-next]"] }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /the markup no longer carries \[data-hero-next\] — the carousel keyboard step cannot run/);
});

test("pageCoverageProblems: a content page the gate does not render is the #459 shape — it would ship with zero browser-rendered coverage", () => {
  assert.deepEqual(
    pageCoverageProblems(["404.html", "index.html", "new-page.html", "stories/index.html"], ["discord/index.html"], ["index.html", "stories/index.html", "404.html"]),
    ["new-page.html is a committed content page but is not in the gate's PAGES list — it would ship with zero browser-rendered coverage (the #459 shape)"],
  );
  // Every unrendered content page is its own problem, so a run names them all.
  assert.deepEqual(
    pageCoverageProblems(["a.html", "b.html", "index.html"], [], ["index.html"]),
    [
      "a.html is a committed content page but is not in the gate's PAGES list — it would ship with zero browser-rendered coverage (the #459 shape)",
      "b.html is a committed content page but is not in the gate's PAGES list — it would ship with zero browser-rendered coverage (the #459 shape)",
    ],
  );
});

test("pageCoverageProblems: a redirect shortcut in the gate's list is reported, so the gate can never render a shortcut instead of its target", () => {
  assert.deepEqual(
    pageCoverageProblems(["index.html"], ["discord/index.html", "meet/index.html"], ["discord/index.html", "index.html"]),
    ["discord/index.html is a redirect shortcut but is in the gate's PAGES list — the gate would render the shortcut's meta refresh, never the content page it forwards to"],
  );
});

test("pageCoverageProblems: a list that is exactly the tree's content pages reports nothing", () => {
  assert.deepEqual(
    pageCoverageProblems(["404.html", "index.html", "stories/index.html"], ["discord/index.html", "meet/index.html"], ["index.html", "stories/index.html", "404.html"]),
    [],
  );
});

test("runGate: renders every page at every viewport in every engine and color scheme, closes every handle and reports nothing when clean", async () => {
  const driver = fakeDriver();
  assert.deepEqual(await runGate(driver), []);
  assert.deepEqual(
    driver.opened,
    ENGINES.flatMap((engine) => PAGES.flatMap((page) => VIEWPORTS.flatMap((viewport) => SCHEMES.map((scheme) => `${engine.name}:${page}@${viewport.name}:${scheme}`)))),
  );
  assert.deepEqual(driver.closed, driver.opened);
});

test("runGate: the scheme marker is asserted only on the pages that link the site stylesheet", async () => {
  const driver = fakeDriver();
  await runGate(driver);
  assert.deepEqual(
    driver.schemeAsked,
    ENGINES.flatMap((engine) => SCHEME_MARKER.pages.flatMap((page) => VIEWPORTS.flatMap((viewport) => SCHEMES.map((scheme) => `${engine.name}:${page}@${viewport.name}:${scheme}`)))),
  );
});

test("runGate: the first-load weight is measured on the front door at the desktop width in every engine and color scheme, and nowhere else (#633)", async () => {
  const driver = fakeDriver();
  await runGate(driver);
  assert.deepEqual(
    driver.weightAsked,
    ENGINES.flatMap((engine) => SCHEMES.map((scheme) => `${engine.name}:${WEIGHT.page}@${WEIGHT.viewportNames[0]}:${scheme}`)),
  );
});

test("runGate: a front door over the first-load budget is reported with the engine that measured it, and `weight: null` opts the step out", async () => {
  const over = fakeDriver({ "chromium:index.html@desktop:dark": { weight: cleanWeightMeasurement({ bytes: WEIGHT.budgetBytes - WEIGHT.siblingBudgetBytes + 1 }) } });
  const problems = await runGate(over);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], /^\[chromium\] index\.html at a 1280px viewport: the front door's first load transferred \d+ bytes of this site's own resources/);
  const optedOut = fakeDriver();
  await runGate(optedOut, { weight: null });
  assert.deepEqual(optedOut.weightAsked, []);
});

test("runGate: the carousel is asserted only on its page, and only at the widths its track scrolls", async () => {
  const driver = fakeDriver();
  await runGate(driver);
  assert.deepEqual(
    driver.carouselAsked,
    ENGINES.flatMap((engine) => CAROUSEL.viewportNames.flatMap((name) => SCHEMES.map((scheme) => `${engine.name}:${CAROUSEL.page}@${name}:${scheme}`))),
  );
});

test("runGate: a carousel reach the engine withheld is re-measured in a fresh context, and a clean second pass names the transient fault instead of failing (#578)", async (t) => {
  // The failing CI shape: every Next click's programmatic scrollTo dropped by
  // headless WebKit, the track still at the offset the Tab walk left it, in
  // one cell only — while the same engine, width and scheme family passed in
  // the runs around it. The re-measure must be the measurement that counts.
  const key = `webkit:${CAROUSEL.page}@desktop:dark`;
  const driver = fakeDriver({
    [key]: {
      carousel: [
        { scrollable: true, slideCount: 12, current: 1, scrollLeft: 336, maxScrollLeft: 2928, scrolls: 0 },
        { scrollable: true, slideCount: 12, current: 11, scrollLeft: 2928, maxScrollLeft: 2928, scrolls: 11 },
      ],
    },
  });
  const logged = [];
  t.mock.method(console, "log", (...args) => logged.push(args.join(" ")));
  assert.deepEqual(await runGate(driver), [], "the re-measured pass is the measurement that counts");
  assert.equal(driver.carouselAsked.filter((asked) => asked === key).length, 2, "the combination is measured twice");
  assert.equal(driver.opened.filter((opened) => opened === key).length, 2, "the re-measure opens a fresh context of the same combination");
  assert.equal(driver.closed.filter((closed) => closed === key).length, 2, "the fresh context is closed too");
  assert.ok(logged.some((line) => line.includes("the engine withheld the page's scrolls") && line.includes("re-measuring in a fresh context")), "the re-measure is named");
  assert.ok(logged.some((line) => line.startsWith("::warning::") && line.includes("passed only after a re-measure")), "a pass that holds only after the retry warns, the #518 probe-retry precedent");
});

test("runGate: a carousel reach the engine withheld on both passes stays reported, from the confirming pass (#578)", async (t) => {
  const key = `webkit:${CAROUSEL.page}@desktop:dark`;
  const withheld = { scrollable: true, slideCount: 12, current: 1, scrollLeft: 336, maxScrollLeft: 2928, scrolls: 0 };
  const driver = fakeDriver({ [key]: { carousel: [{ ...withheld }, { ...withheld }] } });
  const logged = [];
  t.mock.method(console, "log", (...args) => logged.push(args.join(" ")));
  const problems = await runGate(driver);
  assert.equal(problems.length, 2, "a short reach that holds across the re-measure is still the gate's problem");
  assert.match(problems[0], /^\[webkit\] projects\/index\.html at a 1280px viewport: after clicking Next through every slide the current slide is 1, never the last \(11\)/);
  assert.match(problems[1], /^\[webkit\] projects\/index\.html at a 1280px viewport: the carousel track stopped at 336px of its 2928px maximum scroll/);
  assert.equal(driver.opened.filter((opened) => opened === key).length, 2, "the re-measure ran");
  assert.ok(!logged.some((line) => line.startsWith("::warning::")), "no warning: nothing passed only after the retry");
});

test("runGate: a short reach whose track scrolled is the page's own #408 shape — no re-measure softens it", async () => {
  const key = `chromium:${CAROUSEL.page}@desktop:dark`;
  const driver = fakeDriver({
    [key]: { carousel: { scrollable: true, slideCount: 12, current: 6, scrollLeft: 2016, maxScrollLeft: 2928, scrolls: 7 } },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^\[chromium\] projects\/index\.html at a 1280px viewport: after clicking Next through every slide the current slide is 6, never the last \(11\)/);
  assert.equal(driver.opened.filter((opened) => opened === key).length, 1, "a reach that scrolled is measured once");
});

test("runGate: the story dialog is driven only on its page, at every width in the matrix", async () => {
  const driver = fakeDriver();
  await runGate(driver);
  assert.deepEqual(
    driver.dialogAsked,
    ENGINES.flatMap((engine) => VIEWPORTS.flatMap((viewport) => SCHEMES.map((scheme) => `${engine.name}:${STORY_DIALOG.page}@${viewport.name}:${scheme}`))),
  );
});

test("runGate: the Tab walk is driven on every rendered page, in every combination of the matrix", async () => {
  const driver = fakeDriver();
  await runGate(driver);
  assert.deepEqual(
    driver.walkAsked,
    ENGINES.flatMap((engine) => PAGES.flatMap((page) => VIEWPORTS.flatMap((viewport) => SCHEMES.map((scheme) => `${engine.name}:${page}@${viewport.name}:${scheme}`)))),
  );
});

test("runGate: the story dialog's keyboard flow is driven wherever its pointer flow is, and the ACMM keyboard flow wherever the tablist flow is", async () => {
  const driver = fakeDriver();
  await runGate(driver);
  assert.deepEqual(driver.dialogKeyboardAsked, driver.dialogAsked, "the keyboard dialog step must cover exactly the combinations the pointer dialog flow covers");
  assert.deepEqual(driver.acmmKeyboardAsked, driver.acmmAsked, "the ACMM keyboard step must cover exactly the combinations the tablist flow covers");
});

test("runGate: the carousel keyboard flow is driven on each carousel's page, at that carousel's widths, in matrix order", async () => {
  const driver = fakeDriver();
  await runGate(driver);
  const heroKeys = (engine) => CAROUSEL_KEYBOARD.hero.viewportNames.flatMap((name) => SCHEMES.map((scheme) => `${engine.name}:${CAROUSEL_KEYBOARD.hero.page}@${name}:${scheme}`));
  const projectsKeys = (engine) => CAROUSEL_KEYBOARD.projects.viewportNames.flatMap((name) => SCHEMES.map((scheme) => `${engine.name}:${CAROUSEL_KEYBOARD.projects.page}@${name}:${scheme}`));
  assert.deepEqual(
    driver.carouselKeyboardAsked,
    ENGINES.flatMap((engine) => [...heroKeys(engine), ...projectsKeys(engine)]),
  );
  // The hero flow covers the hero step's own combinations, and the projects
  // flow the reach step's — the keyboard twin cannot silently narrow.
  assert.deepEqual(driver.carouselKeyboardAsked.filter((key) => key.includes(`:${CAROUSEL_KEYBOARD.hero.page}@`)), driver.heroAsked, "the hero keyboard step must cover exactly the combinations the hero step covers");
  assert.deepEqual(driver.carouselKeyboardAsked.filter((key) => key.includes(`:${CAROUSEL_KEYBOARD.projects.page}@`)), driver.carouselAsked, "the projects keyboard step must cover exactly the combinations the reach step covers");
  for (const name of CAROUSEL_KEYBOARD.hero.viewportNames) {
    assert.ok(VIEWPORTS.some((viewport) => viewport.name === name), `CAROUSEL_KEYBOARD.hero names viewport "${name}" but VIEWPORTS does not`);
  }
  for (const name of CAROUSEL_KEYBOARD.projects.viewportNames) {
    assert.ok(VIEWPORTS.some((viewport) => viewport.name === name), `CAROUSEL_KEYBOARD.projects names viewport "${name}" but VIEWPORTS does not`);
  }
});

test("runGate: a scripted carousel keyboard regression is reported under its engine, before that combination's pointer reach problems", async () => {
  const driver = fakeDriver({
    "chromium:index.html@mobile:dark": { carouselKeyboard: cleanHeroCarouselKeyboardFlow({ enter: { reached: true, tabs: 21, focus: visibleLanding({ label: "button.hero-btn" }), before: 0, after: 0 } }) },
    "chromium:projects/index.html@tablet:dark": {
      carouselKeyboard: cleanProjectsCarouselKeyboardFlow({ space: { reached: true, tabs: 15, focus: visibleLanding({ label: "button.car-btn" }), index: -1, before: 4, after: 4 } }),
      carousel: { scrollable: true, slideCount: 12, current: 6, scrollLeft: 1920, maxScrollLeft: 2928, scrolls: 7 },
    },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 4);
  assert.match(problems[0], /^\[chromium\] index\.html at a 320px viewport: Enter on the carousel's Next button leaves the carousel on slide 1 of 4/);
  assert.match(problems[1], /^\[chromium\] projects\/index\.html at a 768px viewport: Space on the carousel's Next button leaves the carousel on slide 5 of 12/);
  assert.match(problems[2], /^\[chromium\] projects\/index\.html at a 768px viewport: after clicking Next through every slide the current slide is 6/);
  assert.match(problems[3], /^\[chromium\] projects\/index\.html at a 768px viewport: the carousel track stopped at 1920px of its 2928px maximum scroll/);
});

test("runGate: keyboard: null opts every keyboard step out without dropping the pointer flows", async () => {
  const driver = fakeDriver();
  assert.deepEqual(await runGate(driver, { keyboard: null }), []);
  assert.deepEqual(driver.walkAsked, [], "keyboard: null skips the Tab walk");
  assert.deepEqual(driver.carouselKeyboardAsked, [], "keyboard: null skips the carousel keyboard flow");
  assert.deepEqual(driver.dialogKeyboardAsked, [], "keyboard: null skips the dialog keyboard flow");
  assert.deepEqual(driver.acmmKeyboardAsked, [], "keyboard: null skips the ACMM keyboard flow");
  assert.deepEqual(
    driver.dialogAsked,
    ENGINES.flatMap((engine) => VIEWPORTS.flatMap((viewport) => SCHEMES.map((scheme) => `${engine.name}:${STORY_DIALOG.page}@${viewport.name}:${scheme}`))),
    "the pointer dialog flow still runs",
  );
});

test("runGate: a scripted keyboard regression is reported under its engine, after that combination's overflow problems", async () => {
  const driver = fakeDriver({
    "chromium:stories/index.html@mobile:dark": {
      overflow: { scrollWidth: 400, clientWidth: 320 },
      walk: cleanFocusWalk({ landings: [{ label: "a.skip", outlineWidth: "0px", outlineStyle: "none", boxShadow: "none" }] }),
      dialogKeyboard: cleanDialogKeyboardFlow({ wrappedForward: false, wrappedBackward: false }),
    },
    "chromium:index.html@desktop:dark": { acmmKeyboard: cleanAcmmKeyboardFlow({ reached: false, tabs: 60, focus: null, arrowMoved: false, entered: null }) },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 5);
  assert.match(problems[0], /^\[chromium\] index\.html at a 1280px viewport: Tab never reaches an ACMM level button within 60 presses/);
  assert.match(problems[1], /^\[chromium\] stories\/index\.html at a 320px viewport: the document is 400px wide/);
  assert.match(problems[2], /^\[chromium\] stories\/index\.html at a 320px viewport: a\.skip shows no visible focus indication/);
  assert.match(problems[3], /^\[chromium\] stories\/index\.html at a 320px viewport: Tab from the dialog's last focusable control does not wrap/);
  assert.match(problems[4], /^\[chromium\] stories\/index\.html at a 320px viewport: Shift\+Tab from the dialog's first focusable control does not wrap/);
});

test("runGate: each keyboard step runs before its pointer twin, so a broken keyboard flow is named before the pointer flow piles on", async () => {
  // The order is a contract of the driver interface, not a stylistic choice:
  // the pointer dialog flow leaves the dialog open (a second showModal()
  // would throw), and the pointer tablist flow's synthetic click lands focus
  // on the tab it activated, past which a forward Tab walk cannot reach the
  // tablist — the keyboard steps must go first.
  const driver = fakeDriver({
    "chromium:index.html@mobile:dark": { acmmKeyboard: cleanAcmmKeyboardFlow({ arrowMoved: false }), acmm: cleanAcmmFlow({ activated: false }) },
    "chromium:stories/index.html@mobile:dark": { dialogKeyboard: cleanDialogKeyboardFlow({ escapeClosed: false }), dialog: cleanDialogFlow({ opened: false }) },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 4);
  assert.match(problems[0], /^\[chromium\] index\.html at a 320px viewport: ArrowRight on a level button does not move the tablist's selection/);
  assert.match(problems[1], /^\[chromium\] index\.html at a 320px viewport: clicking level 4's tab does not activate its panel/);
  assert.match(problems[2], /^\[chromium\] stories\/index\.html at a 320px viewport: Escape does not close the story dialog/);
  assert.match(problems[3], /^\[chromium\] stories\/index\.html at a 320px viewport: clicking \[data-story-open\] does not open the story dialog/);
});

test("runGate: the ACMM tablist and hero carousel are driven only on their page, at the bracketing widths of the matrix", async () => {
  const driver = fakeDriver();
  await runGate(driver);
  assert.deepEqual(
    driver.acmmAsked,
    ENGINES.flatMap((engine) => ACMM.viewportNames.flatMap((name) => SCHEMES.map((scheme) => `${engine.name}:index.html@${name}:${scheme}`))),
  );
  assert.deepEqual(
    driver.heroAsked,
    ENGINES.flatMap((engine) => HERO.viewportNames.flatMap((name) => SCHEMES.map((scheme) => `${engine.name}:index.html@${name}:${scheme}`))),
  );
  for (const name of ACMM.viewportNames) {
    assert.ok(VIEWPORTS.some((viewport) => viewport.name === name), `ACMM names viewport "${name}" but VIEWPORTS does not`);
  }
  for (const name of HERO.viewportNames) {
    assert.ok(VIEWPORTS.some((viewport) => viewport.name === name), `HERO names viewport "${name}" but VIEWPORTS does not`);
  }
});

test("runGate: the default-motion render opens one context per engine after that engine's matrix, and is skipped when its page, viewport or scheme is configured away", async () => {
  const driver = fakeDriver();
  assert.deepEqual(await runGate(driver), []);
  // The hero and the projects carousel live on different pages (#517): every
  // engine renders the hero page, and the projects page is rendered only on
  // the engines that can measure it.
  const heroKey = (engine) => `${engine.name}:${MOTION.page}@${MOTION.viewportName}:${MOTION.scheme}`;
  const projectsKey = (engine) => `${engine.name}:${MOTION.projectsPage}@${MOTION.viewportName}:${MOTION.scheme}`;
  assert.deepEqual(
    driver.motionOpened,
    ENGINES.flatMap((engine) => [heroKey(engine), ...(MOTION.projectsEngines.includes(engine.name) ? [projectsKey(engine)] : [])]),
  );
  assert.deepEqual(driver.motionAsked, driver.motionOpened, "every opened default-motion context is asked for its flow");
  assert.deepEqual(driver.motionClosed, driver.motionOpened, "every opened default-motion context is closed");
  // The projects-carousel assertions are scoped to the engines whose headless
  // builds perform the script's smooth scrollTo (#491); the hero assertions
  // run on every engine.
  assert.deepEqual(
    driver.motionConfigs.map(({ key, motion }) => [key, motion.heroAssessed, motion.projectsAssessed]),
    ENGINES.flatMap((engine) => [[heroKey(engine), true, false], ...(MOTION.projectsEngines.includes(engine.name) ? [[projectsKey(engine), false, true]] : [])]),
  );
  const otherPage = fakeDriver();
  await runGate(otherPage, { pages: ["a.html"] });
  assert.deepEqual(otherPage.motionOpened, [], "a page list without the motion pages skips the default-motion render");
  const heroPageOnly = fakeDriver();
  await runGate(heroPageOnly, { pages: [MOTION.page] });
  assert.deepEqual(heroPageOnly.motionOpened, ENGINES.map(heroKey), "a page list without the projects page renders the hero page alone");
  const projectsPageOnly = fakeDriver();
  await runGate(projectsPageOnly, { pages: [MOTION.projectsPage] });
  assert.deepEqual(projectsPageOnly.motionOpened, MOTION.projectsEngines.map((name) => projectsKey({ name })), "a page list without the hero page renders the projects page alone, on the engines that assess it");
  const otherViewport = fakeDriver();
  await runGate(otherViewport, { viewports: [{ name: "tablet", width: 768 }] });
  assert.deepEqual(otherViewport.motionOpened, [], "a viewport list without the motion viewport skips the default-motion render");
  const otherScheme = fakeDriver();
  await runGate(otherScheme, { schemes: ["light"] });
  assert.deepEqual(otherScheme.motionOpened, [], "a scheme list without the motion scheme skips the default-motion render");
  const optedOut = fakeDriver();
  await runGate(optedOut, { motion: null });
  assert.deepEqual(optedOut.motionOpened, [], "motion: null opts the default-motion render out entirely");
  const allEngines = fakeDriver();
  await runGate(allEngines, { motion: { ...MOTION, projectsEngines: ENGINES.map((engine) => engine.name) } });
  assert.deepEqual(
    allEngines.motionConfigs.filter(({ motion }) => motion.projectsAssessed).map(({ key }) => key),
    ENGINES.map(projectsKey),
    "an engine list naming every engine assesses the projects carousel on all of them",
  );
});

test("runGate: a scripted default-motion regression is reported under its engine, after that engine's matrix problems", async () => {
  const driver = fakeDriver({
    "chromium:index.html@mobile:dark": { overflow: { scrollWidth: 400, clientWidth: 320 } },
    "motion:chromium:index.html@desktop:dark": { motion: cleanMotionFlow({ heroAdvances: 0 }) },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^\[chromium\] index\.html at a 320px viewport: the document is 400px wide/);
  assert.match(problems[1], /^\[chromium\] index\.html at a 1280px viewport in the dark color scheme under default motion: the hero carousel did not auto-advance/);
});

test("runGate: browser runtime errors from the default-motion render are reported under its engine", async () => {
  const driver = fakeDriver({
    "motion:webkit:index.html@desktop:dark": { runtimeErrors: ["uncaught exception: TypeError: Cannot read properties of null (reading 'addEventListener')"] },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^\[webkit\] index\.html at a 1280px viewport: browser runtime error — uncaught exception: TypeError: Cannot read properties of null/);
});

test("runGate: the no-JavaScript render opens one context per page, viewport and scheme on its engine, after that engine's matrix, and is skipped when configured away", async () => {
  const driver = fakeDriver();
  assert.deepEqual(await runGate(driver), []);
  assert.deepEqual(
    driver.noJsOpened,
    PAGES.flatMap((page) => VIEWPORTS.flatMap((viewport) => SCHEMES.map((scheme) => `chromium:${page}@${viewport.name}:${scheme}`))),
  );
  assert.deepEqual(driver.noJsAsked, driver.noJsOpened, "every opened no-JavaScript context is asked for its flow");
  assert.deepEqual(driver.noJsClosed, driver.noJsOpened, "every opened no-JavaScript context is closed");
  // The render belongs to the engine NO_JS names: an engine list without it
  // opens none (the #489 pass is Chromium-only because no page script runs,
  // so engine differences reduce to CSS rendering).
  const otherEngine = fakeDriver();
  await runGate(otherEngine, { engines: [ENGINES[1]] });
  assert.deepEqual(otherEngine.noJsOpened, [], "an engine list without the no-JavaScript engine skips the render");
  const optedOut = fakeDriver();
  await runGate(optedOut, { noJs: null });
  assert.deepEqual(optedOut.noJsOpened, [], "noJs: null opts the no-JavaScript render out entirely");
  const narrowed = fakeDriver();
  await runGate(narrowed, { pages: ["a.html"], viewports: [{ name: "tiny", width: 240 }], schemes: ["dark"] });
  assert.deepEqual(narrowed.noJsOpened, ["chromium:a.html@tiny:dark"], "a narrowed matrix narrows the no-JavaScript render with it");
});

test("runGate: a scripted no-JavaScript regression is reported under its engine, after that engine's matrix and motion problems", async () => {
  const driver = fakeDriver({
    "chromium:index.html@mobile:dark": { overflow: { scrollWidth: 400, clientWidth: 320 } },
    "no-js:chromium:index.html@mobile:dark": { noJs: cleanNoJsFlow({ keptNoJs: false, htmlClasses: "js" }), overflow: { scrollWidth: 400, clientWidth: 320 } },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 3);
  assert.match(problems[0], /^\[chromium\] index\.html at a 320px viewport: the document is 400px wide/);
  assert.match(problems[1], /^\[chromium\] index\.html at a 320px viewport without JavaScript: documentElement carries "js", not the no-js class/);
  assert.match(problems[2], /^\[chromium\] index\.html at a 320px viewport without JavaScript: the document is 400px wide/);
});

test("runGate: browser runtime errors from the no-JavaScript render are reported under its engine", async () => {
  // Scripts are disabled in these contexts, so no page error can occur — but
  // a 404'd same-origin subresource still logs an error-level console
  // message, and the no-JavaScript state must not ship one.
  const driver = fakeDriver({
    "no-js:chromium:stories/index.html@mobile:dark": { runtimeErrors: ["console error from http://127.0.0.1:49152/missing.png: Failed to load resource: the server responded with a status of 404 (Not Found)"] },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^\[chromium\] stories\/index\.html at a 320px viewport: browser runtime error — console error from http:\/\/127\.0\.0\.1:49152\/missing\.png/);
});

test("runGate: a scripted ACMM or hero regression is reported after that combination's overflow problems, in matrix order", async () => {
  const driver = fakeDriver({
    "chromium:index.html@mobile:dark": { overflow: { scrollWidth: 400, clientWidth: 320 }, acmm: cleanAcmmFlow({ activated: false }) },
    "chromium:index.html@desktop:dark": { hero: cleanHeroFlow({ visible: [] }) },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 3);
  assert.match(problems[0], /^\[chromium\] index\.html at a 320px viewport: the document is 400px wide/);
  assert.match(problems[1], /^\[chromium\] index\.html at a 320px viewport: clicking level 4's tab does not activate its panel/);
  assert.match(problems[2], /^\[chromium\] index\.html at a 1280px viewport: no hero slide lays out at a visible size after load/);
});

test("runGate: an engine-only regression is reported under its engine, and the clean engine's render reports nothing", async () => {
  // The #453 shape: a layout break only one engine's rendering sees. The
  // problem must name the engine, or a failing run cannot say which browser
  // broke — and the other engine's clean render must not be reported.
  const driver = fakeDriver({
    "webkit:index.html@mobile:dark": { overflow: { scrollWidth: 400, clientWidth: 320 } },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^\[webkit\] index\.html at a 320px viewport: the document is 400px wide/);
});

test("runGate: a scheme-only regression is reported under its scheme, and the clean scheme's render reports nothing", async () => {
  // The #470 shape: a break only one palette's rendering sees. The problem
  // must name the scheme, or a failing run cannot say which palette broke —
  // and the other scheme's clean render must not be reported.
  const driver = fakeDriver({
    "chromium:index.html@mobile:dark": { scheme: { background: CLEAN_SCHEME_MARKERS.light.background, expected: CLEAN_SCHEME_MARKERS.dark.expected } },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^\[chromium\] index\.html at a 320px viewport in the dark color scheme: body computes background-color rgb\(246, 239, 224\), not the dark palette's #14110b — the scheme emulation is not in effect/);
});

test("runGate: scripted regressions are reported per page, viewport and scheme, in matrix order", async () => {
  const driver = fakeDriver({
    "chromium:stories/index.html@mobile:dark": { overflow: { scrollWidth: 400, clientWidth: 320 } },
    "chromium:projects/index.html@desktop:dark": { carousel: { scrollable: true, slideCount: 9, current: 6, scrollLeft: 1920, maxScrollLeft: 2208 } },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 3);
  assert.match(problems[0], /^\[chromium\] projects\/index\.html at a 1280px viewport: .* never the last/);
  assert.match(problems[1], /^\[chromium\] projects\/index\.html at a 1280px viewport: .* maximum scroll/);
  assert.match(problems[2], /^\[chromium\] stories\/index\.html at a 320px viewport: the document is 400px wide/);
});

test("runGate: a scripted dialog regression is reported after that combination's overflow problems", async () => {
  const driver = fakeDriver({
    "chromium:stories/index.html@mobile:dark": {
      overflow: { scrollWidth: 400, clientWidth: 320 },
      dialog: cleanDialogFlow({ opened: false }),
    },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^\[chromium\] stories\/index\.html at a 320px viewport: the document is 400px wide/);
  assert.match(problems[1], /^\[chromium\] stories\/index\.html at a 320px viewport: clicking \[data-story-open\]/);
});

test("runGate: scripted browser runtime errors are reported after that combination's other problems", async () => {
  const driver = fakeDriver({
    "chromium:stories/index.html@mobile:dark": {
      overflow: { scrollWidth: 400, clientWidth: 320 },
      runtimeErrors: ["uncaught exception: TypeError: story form submit handler is gone"],
    },
  });
  const problems = await runGate(driver);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^\[chromium\] stories\/index\.html at a 320px viewport: the document is 400px wide/);
  assert.match(problems[1], /^\[chromium\] stories\/index\.html at a 320px viewport: browser runtime error — uncaught exception: TypeError: story form submit handler is gone$/);
});

test("runGate: a synthetic page whose inline script throws and that references a missing asset fails with the page, viewport and both messages", async () => {
  // The #449 fixture: geometry clean, both scripted flows clean — the browser
  // is the only witness. Each combination opens a fake tab the real
  // collectors attach to, then reports the events a real browser would emit
  // for such a page: one uncaught exception, one 404'd same-origin asset,
  // and the harness's own aborted off-site requests.
  const origin = "http://127.0.0.1:49152";
  const driver = {
    async openPage(page, viewport, engine, scheme) {
      const tab = fakeTab();
      const runtimeErrors = attachRuntimeErrorCollectors(tab, origin);
      tab.emit("pageerror", new Error("ReferenceError: initHero is not defined"));
      tab.emit("console", consoleMessage({ url: `${origin}/assets/fonts/missing.woff2`, text: "Failed to load resource: the server responded with a status of 404 (Not Found)" }));
      tab.emit("console", consoleMessage({ url: "https://github.com/someone.png?size=96", text: "Failed to load resource: net::ERR_FAILED" }));
      return {
        async schemeMarker() {
          return CLEAN_SCHEME_MARKERS[scheme];
        },
        async overflowMetrics() {
          return { scrollWidth: viewport.width, clientWidth: viewport.width };
        },
        async focusWalk() {
          return cleanFocusWalk();
        },
        async carouselReach() {
          return { scrollable: false, slideCount: 0, current: -1, scrollLeft: 0, maxScrollLeft: 0 };
        },
        async dialogKeyboardFlow() {
          return cleanDialogKeyboardFlow();
        },
        async dialogFlow() {
          return cleanDialogFlow();
        },
        async acmmTablist() {
          return cleanAcmmFlow();
        },
        async acmmKeyboardFlow() {
          return cleanAcmmKeyboardFlow();
        },
        async heroVisibility() {
          return cleanHeroFlow();
        },
        async runtimeErrors() {
          return runtimeErrors();
        },
        async close() {},
      };
    },
    async openNoJsPage() {
      return {
        async noJsFlow() {
          return cleanNoJsFlow();
        },
        async overflowMetrics() {
          return { scrollWidth: VIEWPORTS[0].width, clientWidth: VIEWPORTS[0].width };
        },
        async runtimeErrors() {
          return [];
        },
        async close() {},
      };
    },
  };
  const problems = await runGate(driver, { engines: [ENGINES[0]], pages: ["synthetic.html"], viewports: [VIEWPORTS[0]], schemes: [SCHEMES[0]] });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^\[chromium\] synthetic\.html at a 320px viewport: browser runtime error — uncaught exception: ReferenceError: initHero is not defined$/);
  assert.match(
    problems[1],
    /^\[chromium\] synthetic\.html at a 320px viewport: browser runtime error — console error from http:\/\/127\.0\.0\.1:49152\/assets\/fonts\/missing\.woff2: Failed to load resource: the server responded with a status of 404 \(Not Found\)$/,
  );
});

test("runGate: the engine, page, viewport, scheme and carousel matrices are configurable", async () => {
  const driver = fakeDriver();
  assert.deepEqual(await runGate(driver, { engines: [ENGINES[0]], pages: ["a.html"], viewports: [{ name: "tiny", width: 240 }] }), []);
  assert.deepEqual(driver.opened, ["chromium:a.html@tiny:dark", "chromium:a.html@tiny:light"]);
  assert.deepEqual(driver.carouselAsked, [], "a page outside the carousel config is not asked for carousel reach");
  assert.deepEqual(driver.dialogAsked, [], "a page outside the story dialog config is not asked for the dialog flow");
  assert.deepEqual(driver.acmmAsked, [], "a page outside the ACMM config is not asked for the tablist flow");
  assert.deepEqual(driver.walkAsked, ["chromium:a.html@tiny:dark", "chromium:a.html@tiny:light"], "the Tab walk follows the page matrix — every rendered page is walked");
  assert.deepEqual(driver.heroAsked, [], "a page outside the hero config is not asked for hero visibility");
  assert.deepEqual(driver.schemeAsked, [], "a page outside the scheme marker config is not asked for the marker");
  const webkitOnly = fakeDriver();
  assert.deepEqual(await runGate(webkitOnly, { engines: [ENGINES[1]], pages: ["a.html"], viewports: [{ name: "tiny", width: 240 }] }), []);
  assert.deepEqual(webkitOnly.opened, ["webkit:a.html@tiny:dark", "webkit:a.html@tiny:light"], "a single-engine list renders that engine alone");
  const darkOnly = fakeDriver();
  assert.deepEqual(await runGate(darkOnly, { engines: [ENGINES[0]], pages: ["a.html"], viewports: [{ name: "tiny", width: 240 }], schemes: ["dark"] }), []);
  assert.deepEqual(darkOnly.opened, ["chromium:a.html@tiny:dark"], "a single-scheme list renders that scheme alone");
  const narrowed = fakeDriver();
  assert.deepEqual(
    await runGate(narrowed, { engines: [ENGINES[0]], pages: [CAROUSEL.page], viewports: [{ name: "tablet", width: 768 }], carousel: { ...CAROUSEL, viewportNames: ["tablet"] } }),
    [],
  );
  assert.deepEqual(narrowed.carouselAsked, [`chromium:${CAROUSEL.page}@tablet:dark`, `chromium:${CAROUSEL.page}@tablet:light`]);
  const dialogOnly = fakeDriver();
  assert.deepEqual(
    await runGate(dialogOnly, { engines: [ENGINES[0]], pages: ["stories/index.html"], viewports: [{ name: "mobile", width: 320 }], storyDialog: { ...STORY_DIALOG, viewportNames: ["mobile"] } }),
    [],
  );
  assert.deepEqual(dialogOnly.dialogAsked, ["chromium:stories/index.html@mobile:dark", "chromium:stories/index.html@mobile:light"]);
  const acmmOnly = fakeDriver();
  assert.deepEqual(
    await runGate(acmmOnly, { engines: [ENGINES[0]], pages: ["index.html"], viewports: [{ name: "tablet", width: 768 }], acmm: { ...ACMM, viewportNames: ["tablet"] }, hero: { ...HERO, viewportNames: [] } }),
    [],
  );
  assert.deepEqual(acmmOnly.acmmAsked, ["chromium:index.html@tablet:dark", "chromium:index.html@tablet:light"]);
  assert.deepEqual(acmmOnly.heroAsked, [], "a hero config with no viewport names is never asked");
});

test("runGate: a page that cannot be measured fails the run, and its handle is still closed", async () => {
  const closed = [];
  const driver = {
    async openPage() {
      return {
        async schemeMarker() {
          throw new Error("net::ERR_CONNECTION_REFUSED at 320px");
        },
        async overflowMetrics() {
          throw new Error("net::ERR_CONNECTION_REFUSED at 320px");
        },
        async focusWalk() {
          throw new Error("not reached");
        },
        async carouselReach() {
          throw new Error("not reached");
        },
        async dialogKeyboardFlow() {
          throw new Error("not reached");
        },
        async dialogFlow() {
          throw new Error("not reached");
        },
        async acmmTablist() {
          throw new Error("not reached");
        },
        async acmmKeyboardFlow() {
          throw new Error("not reached");
        },
        async heroVisibility() {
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
    async openMotionPage() {
      return {
        async motionFlow() {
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
    async openNoJsPage() {
      return {
        async noJsFlow() {
          throw new Error("not reached");
        },
        async overflowMetrics() {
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
  const carouselPage = readFileSync(join(ROOT, CAROUSEL.page), "utf8");
  for (const selector of [CAROUSEL.root, CAROUSEL.track, CAROUSEL.slide, CAROUSEL.next, CAROUSEL.dots]) {
    assert.ok(carouselPage.includes(selector.slice(1, -1)), `${CAROUSEL.page} no longer carries ${selector}`);
  }
  assert.ok(carouselPage.includes(`classList.toggle('${CAROUSEL.currentClass}'`), "the projects script no longer marks its current slide");
  assert.ok(PAGES.includes(CAROUSEL.page), "the carousel page must be one the gate renders");
});

test("live tree: the carousel reach's first-dot reset relies on the dot controls the page script builds (#581)", () => {
  const carouselPage = readFileSync(join(ROOT, CAROUSEL.page), "utf8");
  // The dots are built by the page's inline script, one button per slide in
  // slide order, and clicking one goes to that slide — the contract the reach
  // step's reset relies on when it clicks the first to start its count from
  // the first slide. If the script's shape changes, the reset's assumption
  // (the wrap's first button is the first slide's) must be re-checked, not
  // silently kept.
  assert.ok(carouselPage.includes("var dots = slides.map(function (slide, i) {"), "the projects script no longer builds one dot per slide");
  assert.ok(carouselPage.includes("dotsWrap.appendChild(b);"), "the projects script no longer appends its dots to the dots wrap in slide order");
  assert.ok(carouselPage.includes("b.addEventListener('click', function () { goTo(i, true); });"), "clicking a dot no longer goes to that dot's slide");
});

test("live tree: the carousel reach records where it arrived, resets to the first slide, and counts only after it (#581)", () => {
  // The reach step's reset lives inside the real-browser driver's in-page
  // evaluate, which no fake driver can execute — so its order is pinned to
  // the entry's source: the arrival state is read first (the evidence the
  // false report lacked), the first dot is clicked and settled before the
  // Next click-through, and the scroll counter attaches after the reset so
  // `scrolls` still counts only the click-through (#578's signal).
  const entry = readFileSync(join(ROOT, "scripts", "viewport-layout.mjs"), "utf8");
  const reach = entry.slice(entry.indexOf("async carouselReach(carousel) {"), entry.indexOf("async dialogKeyboardFlow"));
  assert.ok(reach.includes("reach.startCurrent") && reach.includes("reach.startScrollLeft"), "the reach step must record the slide and scrollLeft it arrived at");
  assert.ok(reach.includes("reach.resetCurrent") && reach.includes("reach.resetScrollLeft"), "the reach step must record where its first-dot reset put the carousel");
  const reset = reach.indexOf("car.dots");
  const counter = reach.indexOf('addEventListener("scroll"');
  const clickThrough = reach.indexOf("car.next");
  assert.ok(reach.includes("reach.scrolls"), "the reach step must still count the click-through's scrolls");
  assert.ok(reset !== -1 && counter !== -1 && clickThrough !== -1, "the reach step no longer carries the reset, the scroll counter and the click-through");
  assert.ok(reset < clickThrough, "the first-dot reset must run before the Next click-through");
  assert.ok(reset < counter, "the scroll counter must attach after the reset, so the reset's own scroll is not counted");
});

test("live tree: every committed content page is in PAGES, and no redirect shortcut is", () => {
  // The completeness direction the live-tree tests above lack (#459): they
  // check PAGES→tree (every listed page is committed), never tree→PAGES. A new
  // content page passed every static gate — each iterates htmlFiles() and
  // filters redirects with isRedirectPage() — while never being loaded in a
  // browser. Enumerate the tree the same way and force each content page into
  // the gate's list.
  const contentPages = [];
  const redirectPages = [];
  for (const page of htmlFiles()) {
    const rel = relative(ROOT, page).split(sep).join("/");
    (isRedirectPage(readFileSync(page, "utf8")) ? redirectPages : contentPages).push(rel);
  }
  // Guard the enumeration against passing vacuously: the tree must still have
  // content pages to check and redirect shortcuts to filter out (html-pages
  // .test.mjs pins both classes against the live tree).
  assert.ok(contentPages.length >= PAGES.length, `htmlFiles() found only ${contentPages.length} content page(s) — the completeness rule would pass vacuously`);
  assert.ok(redirectPages.length > 0, "htmlFiles() found no redirect pages — isRedirectPage() no longer matches the generator's output, so the completeness rule would pass vacuously");
  assert.deepEqual(
    pageCoverageProblems(contentPages, redirectPages, PAGES),
    [],
    "PAGES must list every committed content page and no redirect shortcut — a content page outside PAGES ships with zero browser-rendered coverage (#459)",
  );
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

test("live tree: the keyboard dialog step marks the trap's own focusable ring, so its selector cannot drift from the page script's", () => {
  const stories = readFileSync(join(ROOT, "stories", "index.html"), "utf8");
  // The driver's dialogKeyboardFlow re-derives the trap's first and last
  // focusable control to assert the wraps — with the same selector and
  // offsetParent filter trapFocus uses. If the page script's selector
  // changes, the gate's copy would silently test a different ring, so the
  // exact string is pinned to the markup.
  const focusableSelector = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
  assert.ok(stories.includes(`"${focusableSelector}"`), `stories/index.html no longer carries the trap's focusable selector — the keyboard step's copy (${focusableSelector}) has drifted`);
  // The wiring the keyboard step exercises: the trap listens for keydown, the
  // open focuses the name field, and the close restores the opener's focus.
  assert.ok(stories.includes("dialog.addEventListener(\"keydown\", trapFocus)"), "the story dialog no longer listens for keydown through trapFocus");
  assert.ok(stories.includes("document.getElementById(\"story-name\").focus()"), "the story dialog script no longer focuses #story-name on open");
  assert.ok(stories.includes("lastFocus.focus()"), "the story dialog script no longer restores focus to the opener on close");
});

test("live tree: the ACMM keyboard step's contracts are the ones the tablist script implements", () => {
  const index = readFileSync(join(ROOT, "index.html"), "utf8");
  // The roving tabindex is what makes the tablist keyboard-reachable at all
  // (exactly the active tab stays in the tab order), and the arrow keys are
  // its keyboard navigation — the two contracts acmmKeyboardProblems asserts
  // against real key presses.
  assert.ok(index.includes("button.tabIndex = active ? 0 : -1"), "the ACMM script no longer keeps a roving tabindex on its level buttons");
  assert.ok(index.includes("'ArrowRight'"), "the ACMM script no longer navigates its tablist with ArrowRight");
  assert.ok(index.includes("'ArrowLeft'"), "the ACMM script no longer navigates its tablist with ArrowLeft");
});

test("live tree: the keyboard bounds leave room for the pages the steps actually walk", () => {
  // walkMaxTabs is a sample of the focus order, not the whole of it — it only
  // has to reach controls (zero would make the walk vacuous and report the
  // page keyboard-dead). acmmMaxTabs has to reach past every focusable the
  // markup lays out before the tablist: the real Tab distance observed in a
  // browser is 39, and the markup's focusable-tag count before the first
  // level button (40 today) is the fast-suite proxy for it — script-generated
  // carousel dots and hidden controls shift the two by a control or two, so
  // the bound must exceed the count, not equal it.
  assert.ok(KEYBOARD.walkMaxTabs >= 1, "walkMaxTabs must press Tab at least once, or the walk reports nothing");
  const index = readFileSync(join(ROOT, "index.html"), "utf8");
  const beforeTablist = index.slice(0, index.indexOf(ACMM.tab.slice(1, -1)));
  const focusableTags = (beforeTablist.match(/<a\s|<button|<input|<select|<textarea/g) ?? []).length;
  assert.ok(focusableTags > 0, "index.html carries no focusable tags before the ACMM tablist — the bound pin would pass vacuously");
  assert.ok(
    KEYBOARD.acmmMaxTabs > focusableTags,
    `acmmMaxTabs (${KEYBOARD.acmmMaxTabs}) must exceed the ${focusableTags} focusable tags index.html lays out before the ACMM tablist, or the walk cannot reach a level button`,
  );
});

test("live tree: the gate queries the ACMM tablist selectors the markup carries, and the clicked level exists", () => {
  const index = readFileSync(join(ROOT, "index.html"), "utf8");
  for (const selector of [ACMM.root, ACMM.level, ACMM.tab, ACMM.panel]) {
    assert.ok(index.includes(selector.slice(1, -1)), `index.html no longer carries ${selector}`);
  }
  // Levels and panels are paired by query order, the same pairing the page
  // script uses, so the clicked level must exist as both a tab and a panel.
  assert.ok(index.includes(`id="acmm-tab-${ACMM.activateLevel}"`), `index.html no longer carries the level-${ACMM.activateLevel} tab`);
  assert.ok(index.includes(`id="acmm-panel-${ACMM.activateLevel}"`), `index.html no longer carries the level-${ACMM.activateLevel} panel`);
  // The tab the step clicks away from: the level the markup initially marks
  // active. A different level must be clicked, or the activation path is not
  // exercised.
  assert.notEqual(ACMM.activateLevel, 1, "the step must click a non-default tab, not the markup's initial is-active level");
  assert.ok(index.includes(`classList.toggle('${ACMM.activeClass}'`), "the ACMM script no longer toggles the active class");
  assert.ok(PAGES.includes(ACMM.page), "the ACMM tablist page must be one the gate renders");
  for (const name of ACMM.viewportNames) {
    assert.ok(VIEWPORTS.some((viewport) => viewport.name === name), `ACMM names viewport "${name}" but VIEWPORTS does not`);
  }
});

test("live tree: the gate queries the hero carousel selectors the markup carries", () => {
  const index = readFileSync(join(ROOT, "index.html"), "utf8");
  for (const selector of [HERO.root, HERO.slide]) {
    assert.ok(index.includes(selector.slice(1, -1)), `index.html no longer carries ${selector}`);
  }
  assert.ok(PAGES.includes(HERO.page), "the hero carousel page must be one the gate renders");
  for (const name of HERO.viewportNames) {
    assert.ok(VIEWPORTS.some((viewport) => viewport.name === name), `HERO names viewport "${name}" but VIEWPORTS does not`);
  }
});

test("live tree: the carousel keyboard step queries the controls each carousel's markup carries, and the configs mirror the matrix's", () => {
  const index = readFileSync(join(ROOT, "index.html"), "utf8");
  const projects = readFileSync(join(ROOT, "projects/index.html"), "utf8");
  // The ids and attribute names each selector needs present in the markup.
  const tokens = (selector) => [...selector.matchAll(/#([\w-]+)|\[([^\]=]+)/g)].map((m) => m[1] ?? m[2]);
  for (const selector of [CAROUSEL_KEYBOARD.hero.root, CAROUSEL_KEYBOARD.hero.slide, CAROUSEL_KEYBOARD.hero.next, CAROUSEL_KEYBOARD.hero.spaceTarget]) {
    for (const token of tokens(selector)) {
      assert.ok(index.includes(token), `index.html no longer carries ${token} (from ${selector})`);
    }
  }
  for (const selector of [CAROUSEL_KEYBOARD.projects.root, CAROUSEL_KEYBOARD.projects.slide, CAROUSEL_KEYBOARD.projects.next]) {
    for (const token of tokens(selector)) {
      assert.ok(projects.includes(token), `projects/index.html no longer carries ${token} (from ${selector})`);
    }
  }
  // The mirrored selectors and pages must not drift from the configs the
  // reduce-motion matrix already pins to the markup.
  assert.equal(CAROUSEL_KEYBOARD.hero.page, HERO.page, "CAROUSEL_KEYBOARD.hero.page must mirror HERO.page");
  assert.deepEqual(CAROUSEL_KEYBOARD.hero.viewportNames, HERO.viewportNames, "CAROUSEL_KEYBOARD.hero.viewportNames must mirror HERO.viewportNames");
  assert.equal(CAROUSEL_KEYBOARD.hero.root, HERO.root, "CAROUSEL_KEYBOARD.hero.root must mirror HERO.root");
  assert.equal(CAROUSEL_KEYBOARD.hero.slide, HERO.slide, "CAROUSEL_KEYBOARD.hero.slide must mirror HERO.slide");
  assert.equal(CAROUSEL_KEYBOARD.projects.page, CAROUSEL.page, "CAROUSEL_KEYBOARD.projects.page must mirror CAROUSEL.page");
  assert.deepEqual(CAROUSEL_KEYBOARD.projects.viewportNames, CAROUSEL.viewportNames, "CAROUSEL_KEYBOARD.projects.viewportNames must mirror CAROUSEL.viewportNames");
  assert.equal(CAROUSEL_KEYBOARD.projects.root, CAROUSEL.root, "CAROUSEL_KEYBOARD.projects.root must mirror CAROUSEL.root");
  assert.equal(CAROUSEL_KEYBOARD.projects.slide, CAROUSEL.slide, "CAROUSEL_KEYBOARD.projects.slide must mirror CAROUSEL.slide");
  assert.equal(CAROUSEL_KEYBOARD.projects.next, CAROUSEL.next, "CAROUSEL_KEYBOARD.projects.next must mirror CAROUSEL.next");
  assert.equal(CAROUSEL_KEYBOARD.projects.currentClass, CAROUSEL.currentClass, "CAROUSEL_KEYBOARD.projects.currentClass must mirror CAROUSEL.currentClass");
  assert.ok(PAGES.includes(CAROUSEL_KEYBOARD.hero.page), "the hero keyboard page must be one the gate renders");
  assert.ok(PAGES.includes(CAROUSEL_KEYBOARD.projects.page), "the projects keyboard page must be one the gate renders");
});

test("live tree: the carousel keyboard step's Space targets rely on the dot contracts each page script implements", () => {
  const index = readFileSync(join(ROOT, "index.html"), "utf8");
  const projects = readFileSync(join(ROOT, "projects/index.html"), "utf8");
  // The hero script builds one button per slide, in slide order, appending
  // them to the dots wrap, and clicking one goes to that slide — the contract
  // the Space phase relies on when it expects the carousel on the activated
  // dot's own slide. It also sets no tabIndex on its dots (unlike the
  // projects script below), so every dot stays in the tab order and the walk
  // can reach one whose slide is not current.
  assert.ok(index.includes("var dots = slides.map(function (slide, i) {"), "the hero script no longer builds one dot per slide");
  assert.ok(index.includes("dotsWrap.appendChild(button);"), "the hero script no longer appends its dots to the dots wrap in slide order");
  assert.ok(index.includes("button.addEventListener('click', function () { goTo(i, true); restart(); });"), "clicking a hero dot no longer goes to that dot's slide");
  // The projects dots carry a roving tabindex — only the current slide's own
  // dot is ever in the tab order, so no walk can reach a dot whose
  // activation would advance the carousel. If this pin fails, the projects
  // Space target must be re-checked, not silently kept as the Next button.
  assert.ok(projects.includes("d.tabIndex = on ? 0 : -1"), "the projects dots no longer carry a roving tabindex — the projects Space target must be re-checked");
});

test("live tree: the carousel keyboard bound leaves room for the controls the step walks to", () => {
  // carouselMaxTabs has to walk from the top of the page to the furthest
  // control either carousel step targets: the hero's Next button, which sits
  // behind the hero slide's links, the prev button and every script-built
  // dot. The markup's focusable-tag count before each Next button is the
  // fast-suite proxy for the real Tab distance (hidden-slide links are not
  // focusable, so the hero count overcounts — conservative for a bound that
  // must exceed the distance, never equal it).
  assert.ok(KEYBOARD.carouselMaxTabs >= 1, "carouselMaxTabs must press Tab at least once, or the walk reports nothing");
  const focusableBefore = (page, selector) => {
    const html = readFileSync(join(ROOT, page), "utf8");
    return (html.slice(0, html.indexOf(selector.slice(1, -1))).match(/<a\s|<button|<input|<select|<textarea/g) ?? []).length;
  };
  const heroDots = (readFileSync(join(ROOT, "index.html"), "utf8").match(/data-hero-slide\b/g) ?? []).length;
  const heroDistance = focusableBefore(CAROUSEL_KEYBOARD.hero.page, CAROUSEL_KEYBOARD.hero.next) + heroDots;
  const projectsDistance = focusableBefore(CAROUSEL_KEYBOARD.projects.page, CAROUSEL_KEYBOARD.projects.next);
  assert.ok(heroDistance > 0, "index.html carries no focusable tags before the hero Next button — the bound pin would pass vacuously");
  assert.ok(projectsDistance > 0, "projects/index.html carries no focusable tags before the projects Next button — the bound pin would pass vacuously");
  assert.ok(
    KEYBOARD.carouselMaxTabs > Math.max(heroDistance, projectsDistance),
    `carouselMaxTabs (${KEYBOARD.carouselMaxTabs}) must exceed the ${heroDistance} focusables before the hero Next button and the ${projectsDistance} before the projects one, or the walk cannot reach the controls`,
  );
});

test("live tree: the default-motion step queries the selectors the markup carries, on a page, viewport and scheme the matrix renders", () => {
  const index = readFileSync(join(ROOT, MOTION.page), "utf8");
  const projects = readFileSync(join(ROOT, MOTION.projectsPage), "utf8");
  for (const selector of [MOTION.heroRoot, MOTION.heroSlide]) {
    assert.ok(index.includes(selector.slice(1, -1)), `${MOTION.page} no longer carries ${selector}`);
  }
  for (const selector of [MOTION.carouselRoot, MOTION.carouselTrack, MOTION.carouselSlide, MOTION.carouselNext, MOTION.carouselControls]) {
    assert.ok(projects.includes(selector.slice(1, -1)), `${MOTION.projectsPage} no longer carries ${selector}`);
  }
  // The mirrored selectors must not drift from the configs the reduce-motion
  // matrix already pins to the markup.
  assert.equal(MOTION.heroRoot, HERO.root, "MOTION.heroRoot must mirror HERO.root");
  assert.equal(MOTION.heroSlide, HERO.slide, "MOTION.heroSlide must mirror HERO.slide");
  assert.equal(MOTION.carouselRoot, CAROUSEL.root, "MOTION.carouselRoot must mirror CAROUSEL.root");
  assert.equal(MOTION.carouselTrack, CAROUSEL.track, "MOTION.carouselTrack must mirror CAROUSEL.track");
  assert.equal(MOTION.carouselSlide, CAROUSEL.slide, "MOTION.carouselSlide must mirror CAROUSEL.slide");
  assert.equal(MOTION.carouselNext, CAROUSEL.next, "MOTION.carouselNext must mirror CAROUSEL.next");
  assert.equal(MOTION.carouselCurrentClass, CAROUSEL.currentClass, "MOTION.carouselCurrentClass must mirror CAROUSEL.currentClass");
  assert.ok(PAGES.includes(MOTION.page), "the default-motion hero page must be one the gate renders");
  assert.ok(PAGES.includes(MOTION.projectsPage), "the default-motion projects page must be one the gate renders");
  assert.equal(MOTION.projectsPage, CAROUSEL.page, "MOTION.projectsPage must mirror CAROUSEL.page");
  assert.equal(MOTION.page, HERO.page, "MOTION.page must mirror HERO.page");
  assert.ok(SCHEMES.includes(MOTION.scheme), `MOTION names scheme "${MOTION.scheme}" but SCHEMES does not`);
  assert.ok(["reduce", "no-preference"].includes(MOTION.reducedMotion), `${JSON.stringify(MOTION.reducedMotion)} is not a token Playwright's reducedMotion option takes`);
  // The render must happen where the projects track actually scrolls, or the
  // smooth-scroll reach has nothing to reach.
  assert.ok(CAROUSEL.viewportNames.includes(MOTION.viewportName), `the default-motion viewport (${MOTION.viewportName}) must be one where the projects track scrolls`);
  assert.ok(VIEWPORTS.some((viewport) => viewport.name === MOTION.viewportName), `MOTION names viewport "${MOTION.viewportName}" but VIEWPORTS does not`);
});

test("live tree: the default-motion timings track the page scripts' intervals and bound every wait", () => {
  const index = readFileSync(join(ROOT, MOTION.page), "utf8");
  const projects = readFileSync(join(ROOT, MOTION.projectsPage), "utf8");
  const heroInterval = Number(/AUTO_ROTATE_MS\s*=\s*(\d+)/.exec(index)?.[1]);
  const projectsInterval = Number(/AUTO_ADVANCE_MS\s*=\s*(\d+)/.exec(projects)?.[1]);
  assert.ok(heroInterval > 0, `${MOTION.page} no longer pins AUTO_ROTATE_MS — the hero interval the default-motion step waits for`);
  assert.ok(projectsInterval > 0, `${MOTION.projectsPage} no longer pins AUTO_ADVANCE_MS — the projects interval the default-motion step waits past`);
  assert.equal(MOTION.heroIntervalMs, heroInterval, "MOTION.heroIntervalMs must track the hero script's AUTO_ROTATE_MS");
  const slowest = Math.max(heroInterval, projectsInterval);
  assert.ok(MOTION.advanceTimeoutMs >= slowest * 1.5, `advanceTimeoutMs (${MOTION.advanceTimeoutMs}ms) must bound a full interval of the slower carousel (${slowest}ms) plus slack, or a dead timer looks merely slow`);
  assert.ok(MOTION.pauseProofMs > slowest && MOTION.pauseProofMs < slowest * 1.5, `pauseProofMs (${MOTION.pauseProofMs}ms) must span one interval of the slower carousel (${slowest}ms) without stalling the run`);
  assert.ok(MOTION.doubleFireGuardMs < heroInterval && MOTION.doubleFireGuardMs >= heroInterval / 2, `doubleFireGuardMs (${MOTION.doubleFireGuardMs}ms) must be short of one hero interval (${heroInterval}ms) so the next legitimate tick can never land inside it, and long enough to see a double-firing timer`);
  // The script's own post-scroll sync timeout under no-preference is 450ms;
  // the settle must be at least that, or the next click races the smooth scroll.
  assert.ok(MOTION.smoothSettleMs >= 450, `smoothSettleMs (${MOTION.smoothSettleMs}ms) must be at least the script's own smooth-scroll sync timeout (450ms)`);
});

test("live tree: the engines that assess the projects carousel under default motion are engines the gate renders", () => {
  const names = ENGINES.map((engine) => engine.name);
  assert.ok(MOTION.projectsEngines.length > 0, "an empty projectsEngines list would silently drop the projects-carousel assertions from every engine");
  for (const name of MOTION.projectsEngines) {
    assert.ok(names.includes(name), `projectsEngines names "${name}" but ENGINES does not render it`);
  }
  assert.ok(MOTION.projectsEngines.includes("chromium"), "chromium must assess the projects carousel under default motion — it is the engine both seeded regressions shipped on, and its headless build performs the smooth scrollTo");
  assert.equal(new Set(MOTION.projectsEngines).size, MOTION.projectsEngines.length, "engine names must be unique");
});

test("live tree: the no-JavaScript step queries the selectors the markup carries, on the engine the gate renders, mirroring the matrix configs", () => {
  const index = readFileSync(join(ROOT, "index.html"), "utf8");
  const stories = readFileSync(join(ROOT, "stories", "index.html"), "utf8");
  // The selectors must exist on the pages the config scopes them to.
  assert.ok(index.includes(NO_JS.heroSlide.slice(1, -1)), `index.html no longer carries ${NO_JS.heroSlide}`);
  assert.ok(index.includes('class="hero-controls"'), `index.html no longer carries the hero-controls class the .no-js rule hides`);
  assert.ok(stories.includes(NO_JS.storyOpen.slice(1, -1)), `stories/index.html no longer carries ${NO_JS.storyOpen}`);
  assert.ok(index.includes(NO_JS.levelPanel.slice(1, -1)), `index.html no longer carries ${NO_JS.levelPanel}`);
  // The mirrored selectors and pages must not drift from the configs the
  // script-enabled matrix already pins to the markup.
  assert.equal(NO_JS.heroSlide, HERO.slide, "NO_JS.heroSlide must mirror HERO.slide");
  assert.equal(NO_JS.heroPage, HERO.page, "NO_JS.heroPage must mirror HERO.page");
  assert.equal(NO_JS.storyOpen, STORY_DIALOG.open, "NO_JS.storyOpen must mirror STORY_DIALOG.open");
  assert.equal(NO_JS.storyPage, STORY_DIALOG.page, "NO_JS.storyPage must mirror STORY_DIALOG.page");
  assert.equal(NO_JS.levelPanel, ACMM.panel, "NO_JS.levelPanel must mirror ACMM.panel");
  assert.equal(NO_JS.levelsPage, ACMM.page, "NO_JS.levelsPage must mirror ACMM.page");
  // The engine must be one the gate renders — Chromium alone is enough, since
  // no page script runs and engine differences reduce to CSS rendering.
  assert.ok(ENGINES.some((engine) => engine.name === NO_JS.engine), `NO_JS names engine "${NO_JS.engine}" but ENGINES does not render it`);
});

test("live tree: the no-JavaScript class marker is asserted exactly on the rendered pages that ship the class and the toggle", () => {
  // The pages whose <html> ships the no-js class — the state the one-line
  // toggle replaces with `js` when JavaScript runs. 404.html carries no
  // scripts at all, so it has no JavaScript state to fall back from and must
  // stay out of the marker scope (the same shape the scheme marker's page
  // list tracks for the stylesheet linkers, #470).
  const shippers = PAGES.filter((page) => new RegExp(`<html[^>]*class="[^"]*\\b${NO_JS.htmlClass}\\b`).test(readFileSync(join(ROOT, page), "utf8")));
  assert.ok(shippers.length >= 2, `fewer than two rendered pages ship the ${NO_JS.htmlClass} class — the marker scope would pass vacuously (found ${JSON.stringify(shippers)})`);
  assert.deepEqual(
    [...NO_JS.classPages].sort(),
    [...shippers].sort(),
    `NO_JS.classPages must be exactly the rendered pages that ship the ${NO_JS.htmlClass} class on <html> — a page shipping it outside the scope renders unasserted, a page inside it without the class asserts a state it never had`,
  );
  // Every page in the scope must also carry the toggle, or the marker could
  // never fail and would assert nothing.
  for (const page of NO_JS.classPages) {
    assert.ok(readFileSync(join(ROOT, page), "utf8").includes(`classList.replace('${NO_JS.htmlClass}', 'js')`), `${page} no longer carries the one-line class toggle — the no-JavaScript class marker would always pass`);
  }
});

test("live tree: style.css keeps the .no-js rules and the .js scope the fallback layout composes from", () => {
  // The rendered gate asserts these rules compose in a real browser; these
  // pins make a renamed rule fail the fast suite first, with the rule's own
  // name in the message.
  const css = readFileSync(join(ROOT, "style.css"), "utf8");
  assert.ok(css.includes(".no-js .hero-slide:not(:first-child)"), "style.css no longer hides the fallback hero's later slides — the no-JavaScript hero would stack every slide");
  assert.ok(css.includes(".no-js .hero-controls"), "style.css no longer hides the hero controls without JavaScript — the carousel's dead controls would render");
  assert.ok(css.includes(".no-js [data-story-open]"), "style.css no longer hides the story openers without JavaScript — the #216 dead-opener shape would return");
  // The stacked-panel composition must stay .js-scoped: unscoped, the level
  // panels overlap and the fallback ladder hides five levels of content.
  assert.ok(css.includes(".js .level-detail"), "style.css no longer scopes the stacked level panels to .js — without JavaScript the fallback ladder would stack them on top of each other");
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

test("live tree: the engine matrix keeps more than one engine, each one Playwright exports", () => {
  // The gate ran Chromium alone before #453, so a Safari-only or Firefox-only
  // layout break merged green; the list must never shrink back to one engine.
  assert.ok(ENGINES.length >= 2, "a single-engine list is the #453 regression — the gate rendered Chromium alone while the pages rely on behavior that differs per engine");
  const names = ENGINES.map((engine) => engine.name);
  assert.ok(names.includes("chromium"), "chromium must stay in the engine list — it is the engine both seeded regressions shipped on");
  assert.ok(names.includes("webkit"), "webkit must stay in the engine list (#453) — a Safari-only layout break otherwise merges green");
  assert.ok(names.includes("firefox"), "firefox must stay in the engine list (#466) — a Firefox-only layout break otherwise merges green");
  assert.equal(new Set(names).size, names.length, "engine names must be unique");
  for (const engine of ENGINES) {
    assert.ok(["chromium", "firefox", "webkit"].includes(engine.name), `${JSON.stringify(engine.name)} is not an engine Playwright exports — playwright[${JSON.stringify(engine.name)}].launch() would throw`);
    assert.ok(typeof engine.install === "string" && engine.install.length > 0, `${engine.name} needs the token npx playwright install takes`);
  }
  assert.equal(names[0], "chromium", "chromium renders first, so problem order keeps its historical meaning");
});

test("live tree: the scheme matrix keeps both palettes, each one a token Playwright's colorScheme option takes", () => {
  // The gate rendered only the light scheme before #470 (Playwright's
  // newContext defaults colorScheme to 'light'), so a dark-palette-only
  // rendering regression merged green; the list must never shrink back to one
  // scheme.
  assert.ok(SCHEMES.length >= 2, "a single-scheme list is the #470 regression — the gate rendered the light palette alone while the site ships two");
  assert.ok(SCHEMES.includes("dark"), "dark must stay in the scheme list — it is the site's default palette and what dark-mode OS visitors see");
  assert.ok(SCHEMES.includes("light"), "light must stay in the scheme list — the light palette is what light-mode OS visitors see");
  assert.equal(new Set(SCHEMES).size, SCHEMES.length, "scheme names must be unique");
  for (const scheme of SCHEMES) {
    assert.ok(["dark", "light", "no-preference"].includes(scheme), `${JSON.stringify(scheme)} is not a token Playwright's colorScheme option takes — browser.newContext({ colorScheme: ${JSON.stringify(scheme)} }) would throw`);
  }
});

test("live tree: the scheme marker pages are exactly the rendered pages that link the site stylesheet, and both palettes have a comparable --bg", () => {
  // body's background is var(--bg) only on the pages that link style.css, so
  // the marker scope must track the stylesheet link, not a stale list — and
  // 404.html (own inline dark-only style, page-404.test.mjs pins it) must stay
  // out of it.
  const linkers = PAGES.filter((page) => readFileSync(join(ROOT, page), "utf8").includes('<link rel="stylesheet" href="/style.css">'));
  assert.ok(linkers.length >= 2, `fewer than two rendered pages link /style.css — the marker scope would pass vacuously (found ${JSON.stringify(linkers)})`);
  assert.deepEqual(
    [...SCHEME_MARKER.pages].sort(),
    [...linkers].sort(),
    "SCHEME_MARKER.pages must be exactly the rendered pages that link /style.css — a page painting var(--bg) outside the scope ships unasserted, a page inside it without the link asserts a color it does not paint",
  );
  // Both palettes must yield a plain hex the marker can compare, and the two
  // must differ, or the marker could pass while the emulation is broken.
  const palettes = paletteBackgrounds(readFileSync(join(ROOT, "style.css"), "utf8"), SCHEME_MARKER.token);
  for (const scheme of SCHEMES) {
    assert.ok(typeof palettes[scheme] === "string" && /^#[0-9a-f]{6}$/.test(palettes[scheme]), `style.css's ${scheme} palette must define ${SCHEME_MARKER.token} as a plain #rrggbb hex (found ${JSON.stringify(palettes[scheme])})`);
  }
  assert.notEqual(palettes.dark, palettes.light, "the two palettes paint the same --bg — the scheme marker could not tell an emulated scheme from a broken one");
});

test("live tree: CI's viewport job installs exactly the engines the gate renders", () => {
  // The gate launches one browser per ENGINES entry, so an engine missing from
  // the workflow's install step fails the CI run loudly (launch throws when
  // the engine's browser is absent) — this pin is what keeps an engine from
  // being silently dropped from either list (#453).
  const workflow = readFileSync(join(ROOT, ".github", "workflows", "links.yml"), "utf8");
  const installed = /npx playwright install(?: --with-deps)? ((?:[a-z]+)(?: [a-z]+)*)/.exec(workflow)?.[1]?.split(" ");
  assert.ok(installed, "links.yml no longer runs `npx playwright install` — the viewport job cannot render anything");
  assert.deepEqual(
    [...installed].sort(),
    [...ENGINES.map((engine) => engine.install)].sort(),
    "the engines links.yml installs must be exactly the engines viewport-layout.mjs renders — an engine on one list but not the other either fails CI or renders nothing",
  );
});

test("CLI without Playwright installed prints the install hint and fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "viewport-layout-"));
  try {
    // A copy of the entry and the four modules it imports (#553), so the
    // spawned process (which inherits NODE_V8_COVERAGE from the suite)
    // reports its coverage against the copy, not against scripts/ — the same
    // trick update-csp-hashes.test.mjs uses.
    for (const name of ["viewport-layout.mjs", "viewport-layout_carousel.mjs", "viewport-layout_engines.mjs", "viewport-layout_hero.mjs", "viewport-layout_weight.mjs"]) {
      copyFileSync(join(ROOT, "scripts", name), join(dir, name));
    }
    const result = spawnSync(process.execPath, [join(dir, "viewport-layout.mjs")], { encoding: "utf8" });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /playwright/);
    assert.match(result.stderr, /npm ci/);
    assert.match(result.stderr, new RegExp(`npx playwright install ${ENGINES.map((engine) => engine.install).join(" ")}`), "the hint must install every engine the gate renders");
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

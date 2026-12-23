#!/usr/bin/env node
// Rendered-viewport layout gate: the only check in this repository that loads a
// committed page in a real browser. Every other gate reads markup, CSS text or
// a stub DOM whose geometry the test itself feeds in, so how the real stylesheet
// composes at a real viewport width is never exercised — which is how the two
// shipped layout regressions reached production with every check green: the
// hero title clipped on 320px viewports after a `white-space: nowrap` change
// (#364), and the projects carousel could not reach its last slides on desktop
// and tablet widths (#408); both were caught on the live site after deploy.
// This gate renders each page in the headless browser engines ENGINES lists
// (Chromium, WebKit and Firefox, #453/#466) at a small width matrix, in each
// color scheme SCHEMES lists (dark and light, #470), and asserts the
// invariants those regressions broke:
//   1. no horizontal overflow — documentElement.scrollWidth stays within the
//      viewport (would have caught #364);
//   2. the projects carousel reaches its last slide wherever its track scrolls
//      (would have caught #408);
//   3. the Share-your-story dialog on /stories/ opens at a real visible size,
//      shows its validation state, and produces the prefilled issue URL the
//      stub-DOM test pins (#435) — the dialog's script is otherwise exercised
//      only against a stub DOM, and it already shipped one dead opener (#216);
//   4. the browser reports no runtime error — an uncaught exception in a page
//      script, or an error-level console message a same-origin subresource
//      produced (the local server answers a missing file with a plain 404),
//      changes no geometry and breaks no scripted flow, so it passed every
//      check until #449; the pages' inline scripts are otherwise executed
//      only against stub DOMs, which cannot catch a call that throws against
//      the real DOM.
//   5. the ACMM tablist on / activates a non-default level and its detail
//      panel actually becomes visible (#451) — the tablist's visibility is a
//      three-part composition contract (the inline script toggles `is-active`,
//      style.css hides every panel under `.js .level-detail` and reveals the
//      active one only through `.js .level-detail.is-active`), and a silent
//      break in any part leaves all six panels permanently invisible for every
//      JavaScript visitor while every check stays green;
//   6. the hero carousel on / shows exactly one slide at a visible size after
//      load (#451) — its activation logic is otherwise stub-DOM tested only,
//      and a script or CSS break that leaves the hero stage empty passes every
//      other gate;
//   7. the emulated color scheme actually took effect — body's computed
//      background-color equals the palette's --bg token for that scheme on
//      the pages that link style.css (#470), so a Playwright default change
//      cannot silently collapse the matrix back to one scheme and leave the
//      dark palette — the site's default design — unrendered again;
//   8. the default-motion state renders and behaves (#491) — every context
//      the matrix above opens pins reducedMotion: "reduce" for determinism
//      (instant scrolling, auto-advance off), so the state most visitors
//      actually get, prefers-reduced-motion: no-preference, was never
//      rendered by any executed check: its coverage was entirely stub-DOM
//      (fake timers, geometry the test itself feeds in) and CSS-text gates,
//      and the shipped regressions #210, #271, #273 and #280 all lived
//      exactly there, found on the live site rather than by a gate. One
//      extra context per engine (MOTION) renders index.html under
//      "no-preference" and asserts, with real timers, that the hero
//      auto-advances exactly one slide in a bounded window and holds while
//      the pointer is inside, resuming after it leaves; on the engines whose
//      headless builds perform the script's smooth scrollTo (MOTION's
//      projectsEngines — headless Firefox ignores programmatic smooth
//      scrolls, so its projects track never moves at all), it also asserts
//      the projects carousel pauses on its controls and still reaches its
//      last slide through the smooth-scroll path.
//   9. the no-JavaScript state renders (#489) — every context the matrix
//      above opens runs with JavaScript enabled, so the one-line toggle
//      (index.html:27) always swaps the html element's `no-js` class for
//      `js` before the first assertion, and the static-CSS fallback layout
//      every visitor whose JavaScript is blocked, slow or failing gets was
//      never rendered by any executed check: its coverage was entirely
//      static (no-js-controls.test.mjs reads markup and stylesheet text)
//      or stub-DOM (the behaviour harnesses run the inline scripts, i.e.
//      the post-toggle `.js` state). One extra Chromium context per page,
//      viewport and scheme opens with `javaScriptEnabled: false` and
//      asserts, per page: no horizontal overflow (invariant 1 again, one
//      state over), the html element still carries `no-js` (the toggle
//      never ran), the hero on / shows exactly its first slide with its
//      controls not rendered, the story openers on /stories/ are not
//      rendered, and the ACMM level panels all lay out stacked and visible
//      — without the `js` class, style.css hides every hero slide but the
//      first and never stacks the level-detail panels, so a composition
//      break that only manifests without JavaScript (a stacked-panel rule
//      leaked out of its `.js` scope, a `.no-js` rule that starts hiding
//      content instead of dead controls) merged green while every check
//      stayed green.
//  10. the pages are keyboard-operable and show visible focus (#506) — every
//      scripted flow above drives the pages with synthetic `.click()` calls,
//      and the pages' keyboard affordances were exercised only by stub-DOM
//      harnesses dispatching fake `keydown` events at a DOM whose geometry
//      the test itself feeds in: no check anywhere pressed a real key in a
//      real browser. So a CSS edit that breaks focus indication (a stray
//      `outline: none`, a broken `:focus-visible` selector — the site's only
//      visible-focus indication), or a script change that breaks the story
//      dialog's focus trap or the ACMM tablist's roving tabindex, merged
//      green while the site targets a developer audience with above-average
//      keyboard use. Every matrix context now also drives real keys: a Tab
//      walk per page asserts each keyboard-focused control computes a
//      non-zero outline or a box-shadow; the story dialog is walked through
//      with real Tab presses (focus must stay inside, wrap at both ends,
//      Escape must close and restore focus to the opener); and the ACMM
//      tablist must be reachable by Tab and operable with ArrowRight and
//      Enter, no pointer involved.
// The decision logic lives in the exported functions below and is tested
// against a fake driver, zero dependencies, by scripts/viewport-layout.test.mjs.
// The browser is the gate's single dependency: CI's `viewport` job installs
// Playwright pinned (package.json / package-lock.json, rotated by Dependabot's
// npm ecosystem) and the browsers ENGINES names; locally, run
//   npm ci && npx playwright install chromium webkit firefox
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

// The content pages the gate renders: the site's self-styled pages. index.html,
// the projects/ and integrations/ catalog pages (#517) and stories/index.html
// carry the site stylesheet and nav; 404.html carries
// its own inline <style> (page-404.test.mjs pins it as neither a redirect
// shortcut nor a stylesheet-sharer), and GitHub Pages serves it for every
// unknown path — the availability probe watches it on the live site too — so
// a CSS edit there could ship a layout regression with every other gate
// green. Every other committed page is a redirect shortcut or shares these
// pages' stylesheet and nav — an invariant viewport-layout.test.mjs enforces
// against the tree (#459): every committed non-redirect page must be listed
// here, so a new content page fails the fast suite until it joins this list.
export const PAGES = ["index.html", "projects/index.html", "integrations/index.html", "stories/index.html", "accessibility/index.html", "404.html"];

// The width matrix. 320px is the viewport the #364 hero clip shipped on, 768px
// the tablet width #408 was reported at, 1280px a common desktop width.
export const VIEWPORTS = [
  { name: "mobile", width: 320 },
  { name: "tablet", width: 768 },
  { name: "desktop", width: 1280 },
];

// Viewport height only needs to be tall enough to lay the pages out.
export const PAGE_HEIGHT = 800;

// The color schemes the gate renders (#470). The site ships two palettes
// selected by the operating system's color-scheme preference — the dark tokens
// are the `:root` base in style.css and `@media (prefers-color-scheme: light)`
// overrides them — and Playwright's `browser.newContext` defaults its
// `colorScheme` option to 'light', so before this dimension the gate rendered
// every combination in the light palette alone: a dark-palette-only rendering
// regression (a fat-fingered dark `:root` token a real browser drops, a
// visibility or layout fix hidden inside a scheme-scoped block) merged green
// while the dark palette — what every dark-mode OS visitor sees — was never
// rendered by any executed check. Each entry is the token Playwright's
// `colorScheme` option takes; viewport-layout.test.mjs pins both entries and
// the per-scheme marker that proves the emulation effective, so a scheme
// cannot be silently dropped.
export const SCHEMES = ["dark", "light"];

// The scheme marker (#470): the pages whose <body> background the gate asserts
// against the emulated scheme's palette. `pages` are the content pages that
// link the site stylesheet, where `body { background: var(--bg) }` paints the
// palette's base token — 404.html carries its own inline dark-only <style>
// (page-404.test.mjs pins it as not a stylesheet-sharer), so it has no
// scheme-dependent value to assert, though it is still rendered under both
// schemes. `token` is the custom property the marker reads from each palette's
// `:root` block in style.css; `body` is the element the browser's computed
// style is read from.
export const SCHEME_MARKER = {
  pages: ["index.html", "projects/index.html", "integrations/index.html", "stories/index.html", "accessibility/index.html"],
  token: "--bg",
  body: "body",
};

// The browser engines the gate renders through (#453, #466). Geometry, scrolling
// and event-firing are exactly the class of behavior that differs per engine, and
// the pages rely on features with known cross-engine differences (`scrollend`
// with its debounced-scroll fallback, `<dialog>`, `:focus-visible`,
// `color-mix()`, `backdrop-filter`), so a Safari-only or Firefox-only layout
// break merged green while the gate ran Chromium alone. Adding WebKit (#453)
// closed only the Safari half of that sentence; Firefox (#466) closes the
// Firefox half — the site targets a developer audience, where Firefox's share
// runs well above the consumer average. Playwright ships WebKit and Firefox
// in the same package the tree already pins, so neither engine adds a
// dependency. `name` is the property Playwright exports — the CLI launches each
// engine with `playwright[name].launch()` — and `install` is the token
// `npx playwright install` takes; the self-test pins this list against the
// workflow's install step so an engine cannot be silently dropped.
//
// `ignoredConsole` lists console-error patterns an engine emits about markup
// that is valid elsewhere — never about the page's behavior. WebKit's parser
// does not know the `allow-presentation` sandbox flag the YouTube embeds carry
// (Chromium and Firefox honor it, and featured-video.test.mjs pins it), so it
// logs "'allow-presentation' is an invalid sandbox flag" on every load. The
// pattern is scoped to that one message on that one engine so any other
// console error from WebKit still fails the gate.
export const ENGINES = [
  { name: "chromium", install: "chromium", ignoredConsole: [] },
  { name: "webkit", install: "webkit", ignoredConsole: [/Error while parsing the 'sandbox' attribute: 'allow-presentation' is an invalid sandbox flag/] },
  // Firefox (#466): no console noise is scoped away yet — `ignoredConsole`
  // starts empty so any error-level message Firefox emits about the pages
  // fails the gate; a harness-born message gets a pattern here only after a
  // real run shows it, scoped to that exact message the way WebKit's
  // sandbox-flag warning is.
  { name: "firefox", install: "firefox", ignoredConsole: [] },
];

// Path prefixes hivecommons.dev serves from sibling GitHub Pages project
// repos (PROJECT_SITES in scripts/check-links.sh): they have no file in this
// tree, so the local test server answers them 404 while the live domain
// serves them. A subresource under one of them (the software-factory iframe
// in index.html is one) failing to load is a property of the hermetic
// harness, not of the page, so the runtime-error collector must ignore it.
// viewport-layout.test.mjs pins this list to check-links.sh's.
export const PROJECT_SITE_PREFIXES = ["/software-factory/", "/benchmarks/"];

// The projects carousel is asserted only on the page and at the widths where
// #408 shipped: the widths at which its track actually scrolls. #517 graduated
// the family catalog to projects/index.html and the carousel moved with it, so
// the reach assertions follow the page it renders on. The selectors are the
// ones the inline script queries (page-markup.test.mjs pins them to the
// markup, so a renamed attribute fails the fast suite before this gate runs).
export const CAROUSEL = {
  page: "projects/index.html",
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

// The ACMM maturity-ladder tablist is asserted on the page that carries it, at
// the bracketing widths of the matrix (mobile + desktop keep the run fast).
// Panel visibility is a composition contract across three parts — the inline
// script toggling `is-active`, style.css hiding every panel under
// `.js .level-detail` and revealing the active one only through the single
// `.js .level-detail.is-active` rule — and the stub-DOM and static-CSS gates
// each pin only their own part, so nothing clicks a tab and asserts the panel
// becomes visible (#451). The selectors are the ones the page script queries
// (levels and panels are paired by query order, as the script pairs them);
// `activateLevel` is the 1-based level whose tab the step clicks — a
// non-default one, so the activation path is exercised, not the markup's
// initial `is-active`; `settleMs` lets the panels' 0.3s opacity transition
// finish before visibility is read.
export const ACMM = {
  page: "index.html",
  viewportNames: ["mobile", "desktop"],
  root: "[data-acmm-levels]",
  level: "[data-acmm-level]",
  tab: "[data-acmm-tab]",
  panel: "[data-acmm-panel]",
  activeClass: "is-active",
  activateLevel: 4,
  settleMs: 350,
};

// The hero carousel is asserted after load on the page that carries it, at the
// same bracketing widths: its script hides every slide but the current one
// (`hidden` + `inert`), so a page that activated correctly shows exactly one
// slide at a visible size. Its activation logic is otherwise exercised only
// against a stub DOM (scripts/carousels.test.mjs), and the gate's CAROUSEL
// config targets the projects carousel alone (#451).
export const HERO = {
  page: "index.html",
  viewportNames: ["mobile", "desktop"],
  root: "[data-hero-carousel]",
  slide: "[data-hero-slide]",
};

// The default-motion render (#491): one extra context per engine, scoped to
// keep the run bounded. `reducedMotion` is the token Playwright's
// `browser.newContext` option takes; every context the matrix above opens
// pins "reduce" so scrolling is instant and auto-advance is off, which means
// the no-preference state — what every visitor without an OS reduced-motion
// preference gets, and where the hero auto-rotates, the projects track
// scrolls smoothly and both carousels pause on hover — was never rendered by
// any executed check before this dimension. The page is the one that carries
// both carousels; the viewport is one where the projects track scrolls; the
// scheme is the site's default palette (motion behavior does not depend on
// it); every engine renders, because timers, smooth scrolling and
// event-firing are exactly the class of behavior that differs per engine.
// The selector fields mirror HERO and CAROUSEL so the step queries what the
// reduce-motion matrix already pins (the live-tree tests hold them equal),
// plus the projects controls — hovering them is the #271 shape: the pause
// listener once missed them because they sat outside [data-carousel]. The
// timing fields keep the step deterministic:
//   - `heroIntervalMs` mirrors the hero script's AUTO_ROTATE_MS (the
//     live-tree tests pin the two together);
//   - `advanceTimeoutMs` bounds every wait for an auto-advance, so a stalled
//     timer fails the gate instead of hanging it — and is at least 1.5x the
//     slower carousel's interval, so a dead timer is proven dead, not merely
//     slow;
//   - `doubleFireGuardMs` is the window after the first advance during which
//     a second one means the timer double-fires; it is short of one interval
//     so the next legitimate tick can never land inside it;
//   - `pauseProofMs` is how long the pointer stays inside the carousels —
//     longer than one interval of either carousel, so a pause that does not
//     hold is seen, and short of 1.5x so the run stays bounded;
//   - `smoothSettleMs` is the per-click settle for the projects track, at
//     least the script's own post-scroll sync timeout under no-preference
//     (450ms), so the smooth scroll is allowed to finish before the next
//     click.
// `projectsEngines` names the engines whose headless builds perform the
// script's smooth scrollTo, so the projects-carousel assertions (pause on
// the controls, reach through the smooth-scroll path) are measurable there:
// headless Firefox ignores programmatic smooth scrolls entirely — verified
// with this tree's pinned Playwright build: the track's scrollLeft never
// moves and the script's scroll-sync then reverts the current slide, so a
// reach or pause measurement would report the harness, not the page. WebKit
// is left out until a CI run shows its headless build animates the smooth
// scroll; adding it is then a one-name change. The hero assertions need no
// scrolling (its slides toggle `hidden`), so they run on every engine.
//
// #517 graduated the projects carousel to projects/index.html, so the two
// carousels no longer share a page: the render is split per page. `page` is
// the hero's page (index.html) and is rendered with the hero assertions only;
// `projectsPage` is the projects carousel's page and is rendered, on the
// engines `projectsEngines` names, with the projects assertions only.
export const MOTION = {
  page: "index.html",
  projectsPage: CAROUSEL.page,
  viewportName: "desktop",
  scheme: "dark",
  reducedMotion: "no-preference",
  heroRoot: HERO.root,
  heroSlide: HERO.slide,
  carouselRoot: CAROUSEL.root,
  carouselTrack: CAROUSEL.track,
  carouselSlide: CAROUSEL.slide,
  carouselNext: CAROUSEL.next,
  carouselCurrentClass: CAROUSEL.currentClass,
  carouselControls: "[data-carousel-controls]",
  heroIntervalMs: 7000,
  advanceTimeoutMs: 12000,
  doubleFireGuardMs: 5250,
  pauseProofMs: 8400,
  smoothSettleMs: 600,
  projectsEngines: ["chromium"],
};

// The no-JavaScript render (#489): one extra context per page, viewport and
// scheme, on the single engine `engine` names — Chromium alone is enough,
// because no page script runs, so engine differences reduce to CSS
// rendering, and one engine keeps the pass's cost bounded (18 contexts).
// `javaScriptEnabled: false` is the whole emulation; `htmlClass` is the
// class the pages ship on <html> and the one-line toggle replaces with `js`
// when JavaScript runs, so a context whose scripts silently ran reports the
// `js` class and the marker fails the gate (the #470 scheme shape, one
// dimension over). `classPages` are the rendered pages that ship that class
// and that toggle — 404.html carries no scripts at all, so it has no
// JavaScript state to fall back from and its no-JS render is just its
// render; the class marker is asserted only where the class exists. The
// selector fields mirror HERO, STORY_DIALOG and ACMM so the step queries
// what the reduce-motion matrix already pins (the live-tree tests hold
// them equal):
//   - `heroSlide` — style.css's `.no-js .hero-slide:not(:first-child)` rule
//     must leave exactly the first slide laying out (the markup's own
//     `hidden` attributes on the later slides are the belt to that rule's
//     braces — a markup edit dropping them leaves the rule as the only
//     thing keeping the fallback hero clean);
//   - `heroControls` — the carousel's prev/next/dots cluster is dead
//     without its script, so the `.no-js .hero-controls` rule must keep it
//     from rendering;
//   - `storyOpen` — the Share-your-story openers are dead buttons without
//     their script and shipped exactly that way once (#216), so the
//     `.no-js [data-story-open]` rule must keep them hidden;
//   - `levelPanel` — without the `js` class, style.css's stacked-panel
//     composition (`.js .level-detail` grid-area/opacity rules) never
//     applies, so every panel must lay out in the acmm-details grid's
//     normal flow: visible, and stacked one after another rather than
//     overlapped.
export const NO_JS = {
  engine: "chromium",
  htmlClass: "no-js",
  classPages: ["index.html", "projects/index.html", "integrations/index.html", "stories/index.html", "accessibility/index.html"],
  heroPage: HERO.page,
  heroSlide: HERO.slide,
  heroControls: ".hero-controls",
  storyPage: STORY_DIALOG.page,
  storyOpen: STORY_DIALOG.open,
  levelsPage: ACMM.page,
  levelPanel: ACMM.panel,
};

// The keyboard-interaction dimension (#506): every flow above drives the page
// with synthetic `.click()` calls inside `tab.evaluate`, so the pages' keyboard
// affordances — the story dialog's focus trap, the ACMM tablist's roving
// tabindex and arrow-key navigation, the site's `:focus-visible` indication —
// were exercised only against stub DOMs dispatching fake `keydown` events,
// which by construction cannot see the real DOM's focus order, geometry
// (`offsetParent`) or `:focus-visible` cascade. The three keyboard steps press
// real keys through Playwright's `keyboard` API instead:
//   - a Tab walk on every rendered page (any content page's focusables can
//     regress, and 404.html's links carry only the UA's default focus ring,
//     which a stray inline `outline: none` would erase): `walkMaxTabs` bounds
//     the presses, and the walk stops early once focus reaches `body` again
//     (past the page's last focusable) or stops moving;
//   - the story dialog flow reuses STORY_DIALOG's selectors — it opens the
//     dialog, waits for the script's focus-on-open, then walks forward with
//     real Tab presses until focus wraps from the dialog's last focusable
//     control back to its first (the walk is bounded by the focusable count
//     the page reports, so it grows with the form), presses Shift+Tab for the
//     backward wrap, and Escape for the close-and-restore contract;
//   - the ACMM tablist flow reuses ACMM's selectors — `acmmMaxTabs` bounds the
//     Tab presses it takes to reach a level button (the tablist's roving
//     tabindex keeps exactly one tab in the tab order, index.html carries
//     roughly forty focusables ahead of it), then ArrowRight must move the
//     selection and the focus, and Enter must activate the focused level's
//     panel — the tablist operated end-to-end without a pointer.
export const KEYBOARD = {
  walkMaxTabs: 8,
  acmmMaxTabs: 60,
};

// One problem per overflowing page/viewport combination, none when the document
// fits. 1px is tolerated so rounding cannot fail the gate. `context`, when
// given, is appended to the where-clause so a render state the matrix does
// not cover can name itself — the no-JavaScript render (#489) passes
// " without JavaScript", or an overflow only that state sees would read as
// the script-enabled matrix's.
export function overflowProblems(page, viewport, metrics, context = "") {
  if (metrics.scrollWidth > metrics.clientWidth + 1) {
    return [
      `${page} at a ${viewport.width}px viewport${context}: the document is ${metrics.scrollWidth}px wide but the viewport only ${metrics.clientWidth}px — horizontal overflow (the #364 hero-clip shape)`,
    ];
  }
  return [];
}

// The `--bg` value each emulated color scheme must paint on <body>, read from
// the stylesheet text the marker pages link: the dark palette's token comes
// from the top-level `:root` block, the light one from the `:root` inside
// `@media (prefers-color-scheme: light)` — the same split style-contract
// .test.mjs's contrast section reads. Returns the token text per scheme
// (null when that scheme's block or token is missing, or the token is not a
// plain #rgb/#rrggbb hex), so the marker step fails loudly instead of
// comparing against a guess. Exported so viewport-layout.test.mjs can drive
// it against fixture stylesheets and pin it against the live style.css.
export function paletteBackgrounds(css, token = "--bg") {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const light = /@media\s*\(\s*prefers-color-scheme\s*:\s*light\s*\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(clean);
  const lightRange = light ? [light.index, light.index + light[0].length] : null;
  let darkBlock = "";
  for (const match of clean.matchAll(/(^|\})\s*:root\s*\{([^}]*)\}/g)) {
    const at = match.index + match[0].indexOf(":root");
    if (!lightRange || at < lightRange[0] || at > lightRange[1]) darkBlock += match[2] + ";";
  }
  // The token must start a declaration (preceded by start-of-block or a char
  // that is neither word nor hyphen), so `--bg` cannot match inside a longer
  // token like `--x-bg` or `--bg-2`.
  const tokenValue = (block) => new RegExp(`(?:^|[^\\w-])${token}\\s*:\\s*(#[0-9a-f]{3}|#[0-9a-f]{6})\\s*(?=;|$)`, "i").exec(block)?.[1]?.toLowerCase() ?? null;
  return { dark: tokenValue(darkBlock), light: light ? tokenValue(light[1]) : null };
}

// Normalizes a color the browser reports (`rgb(20, 17, 11)`, with or without
// an alpha) or a hex token from the stylesheet (`#14110b`, `#abc`) to one
// comparable `rgb(r, g, b)` string. Returns null for anything else, so an
// unexpected format is reported rather than silently mismatched.
function normalizedRgb(color) {
  if (typeof color !== "string") return null;
  const text = color.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return `rgb(${[0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)).join(", ")})`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*(?:[\d.]+|%+))?\s*\)$/.exec(text);
  if (rgb) return `rgb(${Number(rgb[1])}, ${Number(rgb[2])}, ${Number(rgb[3])})`;
  return null;
}

// One problem per way the color-scheme emulation can fail to take effect
// (#470). `marker` is what the browser run reports for the emulated scheme:
//   { background, expected }
// where `background` is body's computed background-color and `expected` the
// palette token the stylesheet defines for that scheme (paletteBackgrounds
// reads it). Passing `colorScheme` to newContext is not proof the emulation
// worked: a Playwright default change would silently render every combination
// in one scheme again, so the computed background is compared against the
// emulated scheme's own token — the two palettes paint different values, and
// only a genuinely emulated run matches.
export function schemeProblems(page, viewport, scheme, marker) {
  const where = `${page} at a ${viewport.width}px viewport in the ${scheme} color scheme`;
  const problems = [];
  const actual = normalizedRgb(marker?.background);
  const expected = normalizedRgb(marker?.expected);
  if (actual === null) {
    problems.push(`${where}: body computes background-color ${JSON.stringify(marker?.background)}, which the marker step cannot read as a color`);
  }
  if (expected === null) {
    problems.push(`${where}: the stylesheet's ${scheme} palette token is ${JSON.stringify(marker?.expected)}, not a plain hex color the marker step can compare`);
  }
  if (actual !== null && expected !== null && actual !== expected) {
    problems.push(`${where}: body computes background-color ${marker.background}, not the ${scheme} palette's ${marker.expected} — the scheme emulation is not in effect (the #470 shape)`);
  }
  return problems;
}

// Attaches the browser runtime-error collectors to a Playwright page and
// returns a snapshot function for the errors collected so far. Must be called
// before navigation so a script that throws at parse time is caught (#449):
//   - `pageerror` — every uncaught exception in a page script;
//   - `console` filtered to `type() === "error"` — error-level messages,
//     which is how Chromium reports a subresource the local server answered
//     404 for (a missing stylesheet, font or image; such a failure changes no
//     geometry, so every other dimension of this gate stays green).
// Two classes of error-level message belong to the hermetic harness, not the
// page, and are filtered out: off-site requests the run aborts (avatars, the
// embedded videos — Chromium logs each abort as an error), and the sibling
// project sites the local server cannot serve while the live domain does
// (`prefixes`). A message whose location carries no URL is kept: nothing in
// the harness produces one, so it can only be the page's own.
// Exported so viewport-layout.test.mjs can drive it with a fake tab the same
// way runGate is driven with a fake driver.
export function attachRuntimeErrorCollectors(tab, origin, prefixes = PROJECT_SITE_PREFIXES, ignoredConsole = []) {
  const errors = [];
  tab.on("pageerror", (error) => {
    errors.push(`uncaught exception: ${error && error.message ? error.message : error}`);
  });
  tab.on("console", (message) => {
    if (message.type() !== "error") return;
    if (ignoredConsole.some((pattern) => pattern.test(message.text()))) return;
    const url = message.location()?.url ?? "";
    if (url) {
      if (!url.startsWith(origin)) return;
      if (prefixes.some((prefix) => new URL(url).pathname.startsWith(prefix))) return;
    }
    errors.push(`console error${url ? ` from ${url}` : ""}: ${message.text()}`);
  });
  return () => errors.slice();
}

// One problem per browser runtime error the collectors caught on a page (the
// #449 shape: no metric moves and no scripted flow fails, so only the browser
// sees it). `errors` is what the driver collected over the page's whole
// lifetime — including errors thrown by handlers the carousel and dialog
// steps fire after navigation.
export function runtimeErrorProblems(page, viewport, errors) {
  return (errors ?? []).map((error) => `${page} at a ${viewport.width}px viewport: browser runtime error — ${error}`);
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

// One problem per way the ACMM tablist can fail to reveal a level's detail
// panel in a real browser (#451). `tablist` is what the browser reports after
// clicking the configured level's tab and letting the panels settle:
//   { missing, activated, activeBox, activeOpacity, activePointerEvents,
//     previousOpacity, previousPointerEvents }
// `activated` means the clicked tab is `aria-selected="true"` and its level and
// panel carry `is-active`; the box, opacity and pointer-events are the
// activated panel's computed visibility, and `previous*` the same for the panel
// the markup initially marked active. Opacity is compared with a tolerance so
// a slow transition cannot flake the gate, and pointer-events is asserted
// because the hidden panels must not swallow clicks meant for the active one.
export function acmmProblems(page, viewport, tablist, acmm = ACMM) {
  const where = `${page} at a ${viewport.width}px viewport`;
  const problems = [];
  if (tablist.missing?.length) {
    problems.push(`${where}: the markup no longer carries ${tablist.missing.join(", ")} — the ACMM step cannot run`);
    return problems;
  }
  if (!tablist.activated) {
    problems.push(`${where}: clicking level ${acmm.activateLevel}'s tab does not activate its panel — the ACMM tablist is dead (the #216 dead-opener shape)`);
    return problems;
  }
  if (tablist.activeBox.width <= 0 || tablist.activeBox.height <= 0) {
    problems.push(`${where}: the activated ACMM panel renders into a ${tablist.activeBox.width}x${tablist.activeBox.height}px box, so the level's detail content is not visible — the script/CSS composition contract is broken (the #451 shape)`);
  }
  if (!(tablist.activeOpacity >= 0.99)) {
    problems.push(`${where}: the activated ACMM panel computes opacity ${tablist.activeOpacity}, not 1 — the .js .level-detail.is-active reveal rule is broken or shadowed (the #451 shape)`);
  }
  if (tablist.activePointerEvents !== "auto") {
    problems.push(`${where}: the activated ACMM panel computes pointer-events ${JSON.stringify(tablist.activePointerEvents)}, not "auto" — its links cannot be clicked`);
  }
  if (tablist.previousOpacity !== null && !(tablist.previousOpacity <= 0.01)) {
    problems.push(`${where}: the previously active ACMM panel still computes opacity ${tablist.previousOpacity}, not 0 — two detail panels are visible at once`);
  }
  if (tablist.previousPointerEvents !== null && tablist.previousPointerEvents !== "none") {
    problems.push(`${where}: the previously active ACMM panel still computes pointer-events ${JSON.stringify(tablist.previousPointerEvents)}, not "none" — it swallows clicks meant for the active panel`);
  }
  return problems;
}

// One problem per way the hero carousel can fail to show exactly one slide
// after load (#451). `hero` is what the browser reports without any
// interaction: { missing, slideCount, visible } where `visible` lists every
// slide that lays out at a non-zero box. A correctly activated carousel shows
// exactly one; zero means the activation is dead, more than one means the
// hidden/inert contract broke.
export function heroProblems(page, viewport, hero) {
  const where = `${page} at a ${viewport.width}px viewport`;
  if (hero.missing?.length) {
    return [`${where}: the markup no longer carries ${hero.missing.join(", ")} — the hero step cannot run`];
  }
  if (hero.visible.length === 0) {
    return [`${where}: no hero slide lays out at a visible size after load (${hero.slideCount} slides, none visible) — the hero carousel never activated (the #451 shape)`];
  }
  if (hero.visible.length > 1) {
    return [`${where}: ${hero.visible.length} hero slides are visible at once (slide numbers ${hero.visible.map((slide) => slide.index + 1).join(", ")}) — the carousel's hidden/inert contract is broken`];
  }
  const slide = hero.visible[0];
  if (slide.width <= 0 || slide.height <= 0) {
    return [`${where}: the current hero slide renders into a ${slide.width}x${slide.height}px box, so the hero is not visible at a real size`];
  }
  return [];
}

// One problem per way the default-motion render can fail (#491). `flow` is
// what the browser reports from the no-preference context:
//   { missing, emulated, heroAdvances, heroHeldOnHover, projectsHeldOnHover,
//     heroResumedAfterHover, projectsResumedAfterHover, reach,
//     projectsAssessed }
// where `emulated` proves the motion preference took effect (the #470 scheme
// shape one dimension over: a Playwright default change snapping every
// context back to "reduce" would silently unrender this state again),
// `heroAdvances` counts the slides the hero moved within the bounded window,
// the held/resumed flags pin the pause contract the shipped regressions
// #210 (rotation resumed while the pointer was still inside) and #271
// (hovering the controls did not pause, because they sat outside the pause
// listener's scope) broke, and `reach` is the projects carousel report
// carouselProblems reads — the #408 shape, here composed with the real
// `behavior: "smooth"` scrollTo the script performs only under no-preference.
// `projectsAssessed` is false on engines whose headless builds cannot perform
// that smooth scroll (MOTION.projectsEngines), where the projects flags and
// reach are not measured and so not asserted. A hero that never advances has
// nothing to pause, so its pause flags are asserted only when it advanced
// exactly one slide: the dead-timer problem already names the break, and
// piling the unmeasurable pauses on it would bury it.
export function motionProblems(page, viewport, flow, motion = MOTION) {
  const where = `${page} at a ${viewport.width}px viewport in the ${motion.scheme} color scheme under default motion`;
  const problems = [];
  if (flow.missing?.length) {
    return [`${where}: the markup no longer carries ${flow.missing.join(", ")} — the default-motion step cannot run`];
  }
  if (!flow.emulated) {
    problems.push(`${where}: matchMedia("(prefers-reduced-motion: reduce)") still matches — the motion emulation is not in effect (the #470 shape, one dimension over)`);
  }
  const assessHero = flow.heroAssessed !== false;
  if (assessHero && flow.heroAdvances !== 1) {
    if (flow.heroAdvances === 0) {
      problems.push(`${where}: the hero carousel did not auto-advance within ${motion.advanceTimeoutMs}ms — auto-advance never fires under default motion (the #491 shape)`);
    } else if (flow.heroAdvances > 1) {
      problems.push(`${where}: the hero carousel advanced ${flow.heroAdvances} slides within one interval — auto-advance double-fires under default motion`);
    } else {
      problems.push(`${where}: the default-motion step cannot read the hero's current slide (${flow.heroAdvances}), so auto-advance cannot be measured`);
    }
  }
  if (assessHero && flow.heroAdvances === 1) {
    if (!flow.heroHeldOnHover) {
      problems.push(`${where}: the hero carousel advanced while the pointer was inside it — auto-advance does not pause on hover (the #271 shape)`);
    }
    if (!flow.heroResumedAfterHover) {
      problems.push(`${where}: the hero carousel did not resume auto-advance within ${motion.advanceTimeoutMs}ms of the pointer leaving — rotation stays paused after hover (the #210 shape)`);
    }
  }
  if (flow.projectsAssessed !== false) {
    if (!flow.projectsHeldOnHover) {
      problems.push(`${where}: the projects carousel advanced while the pointer was inside its controls — auto-advance does not pause on hover (the #271 shape)`);
    }
    if (!flow.projectsResumedAfterHover) {
      problems.push(`${where}: the projects carousel did not resume auto-advance within ${motion.advanceTimeoutMs}ms of the pointer leaving — rotation stays paused after hover (the #210 shape)`);
    }
    if (flow.reach) {
      problems.push(...carouselProblems(page, viewport, flow.reach));
    }
  }
  return problems;
}

// One problem per way the no-JavaScript render can fail (#489). `flow` is
// what the browser reports from the javaScriptEnabled: false context:
//   { htmlClasses, keptNoJs, heroSlideCount, heroVisible,
//     heroControlsCount, heroControlsVisible, storyOpenerCount,
//     storyOpenerVisible, panelCount, panelVisible, panelsOverlap }
// where `keptNoJs` proves the JavaScript emulation took effect (the #470
// scheme shape one dimension over: a Playwright default change silently
// running scripts in this context would toggle the html class to `js` and
// unrender the fallback layout again), `heroVisible` lists every hero slide
// laying out at a non-zero box, the visible counters count elements laying
// out at a non-zero box, and `panelsOverlap` reports whether the ACMM level
// panels stack on top of each other instead of in the grid's normal flow.
// The assertions are page-scoped the way the matrix configs are: the hero,
// its controls and the level panels live on index.html, the story openers
// on stories/index.html, and the class marker only on the pages that ship
// the class — so one flow shape serves every rendered page.
export function noJsProblems(page, viewport, flow, noJs = NO_JS) {
  const where = `${page} at a ${viewport.width}px viewport without JavaScript`;
  const problems = [];
  if (noJs.classPages.includes(page) && !flow.keptNoJs) {
    problems.push(`${where}: documentElement carries ${JSON.stringify(flow.htmlClasses)}, not the ${noJs.htmlClass} class — the JavaScript class toggle ran anyway, so this is not the no-JavaScript state (the #489 shape)`);
  }
  if (page === noJs.heroPage) {
    if (flow.heroSlideCount === 0) {
      problems.push(`${where}: the markup no longer carries ${noJs.heroSlide} — the no-JavaScript step cannot run`);
    } else if (flow.heroVisible.length !== 1 || flow.heroVisible[0].index !== 0) {
      problems.push(`${where}: ${flow.heroVisible.length} of ${flow.heroSlideCount} hero slides lay out at a visible size without JavaScript (slide numbers ${flow.heroVisible.map((slide) => slide.index + 1).join(", ") || "none"}) — the .no-js .hero-slide:not(:first-child) rule is broken, so the fallback hero must show exactly its first slide`);
    } else if (flow.heroVisible[0].width <= 0 || flow.heroVisible[0].height <= 0) {
      problems.push(`${where}: the first hero slide renders into a ${flow.heroVisible[0].width}x${flow.heroVisible[0].height}px box without JavaScript, so the fallback hero is not visible at a real size`);
    }
    if (flow.heroControlsCount === 0) {
      problems.push(`${where}: the markup no longer carries ${noJs.heroControls} — the no-JavaScript step cannot run`);
    } else if (flow.heroControlsVisible > 0) {
      problems.push(`${where}: ${flow.heroControlsVisible} of ${flow.heroControlsCount} hero control cluster(s) render without JavaScript — the .no-js .hero-controls rule no longer hides the carousel's dead controls (the #216 shape)`);
    }
  }
  if (page === noJs.storyPage) {
    if (flow.storyOpenerCount === 0) {
      problems.push(`${where}: the markup no longer carries ${noJs.storyOpen} — the no-JavaScript step cannot run`);
    } else if (flow.storyOpenerVisible > 0) {
      problems.push(`${where}: ${flow.storyOpenerVisible} of ${flow.storyOpenerCount} story opener(s) render without JavaScript — the .no-js [data-story-open] rule no longer hides them (the #216 dead-opener shape)`);
    }
  }
  if (page === noJs.levelsPage) {
    if (flow.panelCount === 0) {
      problems.push(`${where}: the markup no longer carries ${noJs.levelPanel} — the no-JavaScript step cannot run`);
    } else {
      if (flow.panelVisible !== flow.panelCount) {
        problems.push(`${where}: only ${flow.panelVisible} of ${flow.panelCount} ACMM level panels lay out at a visible size without JavaScript — the fallback ladder must show every level's detail stacked, not only the script-activated one`);
      }
      if (flow.panelsOverlap) {
        problems.push(`${where}: the ACMM level panels overlap each other without JavaScript — the .js-scoped stacked-panel composition leaked out of its scope, so the fallback ladder hides content (the #489 shape)`);
      }
    }
  }
  return problems;
}

// Whether a keyboard-focused control's computed style shows a visible focus
// indication (#506): a non-none outline with a positive width (the
// `:focus-visible` rules paint `2px solid`, and the UA's default ring reports
// `1px auto`), or a box-shadow (the carousel dots and ACMM cards replace the
// outline with one). The same computed-style technique the scheme marker uses
// for `--bg`, applied to the focus cascade no stub DOM can render.
function focusIndicated(landing) {
  const outlineWidth = parseFloat(landing?.outlineWidth);
  return (
    (landing?.outlineStyle !== "none" && Number.isFinite(outlineWidth) && outlineWidth > 0) ||
    (typeof landing?.boxShadow === "string" && landing.boxShadow !== "none")
  );
}

// One problem per keyboard-focused control that shows no visible focus
// indication (#506). `walk` is what the browser reports after pressing Tab
// through the page's focusables:
//   { landings: [{ label, outlineWidth, outlineStyle, boxShadow }] }
// one landing per press that moved focus onto an element (the walk stops once
// focus reaches body again or stops moving), with the computed styles read
// while the element holds keyboard focus — so a stray `outline: none` or a
// broken `:focus-visible` selector in style.css, invisible to every markup-
// and CSS-text gate, fails here instead of shipping.
export function focusVisibilityProblems(page, viewport, walk) {
  const where = `${page} at a ${viewport.width}px viewport`;
  if (!walk.landings?.length) {
    return [`${where}: Tab reaches no focusable control — the page is keyboard-dead (the #506 shape)`];
  }
  return walk.landings
    .filter((landing) => !focusIndicated(landing))
    .map((landing) => `${where}: ${landing.label} shows no visible focus indication when keyboard-focused (outline ${JSON.stringify(landing.outlineWidth)} ${JSON.stringify(landing.outlineStyle)}, no box-shadow) — the focus styles are broken (the #506 shape)`);
}

// One problem per way the Share-your-story dialog's keyboard operation can
// fail in a real browser (#506). `flow` is what the browser reports after
// opening the dialog, walking it with real Tab presses and pressing Escape:
//   { missing, opened, focusedOnOpen, leaked, wrappedForward,
//     wrappedBackward, escapeClosed, focusRestored, landings }
// where `opened` means the opener click left `<dialog>` open (a dead opener
// short-circuits the step the way dialogProblems short-circuits its own),
// `focusedOnOpen` pins the script's focus-on-open contract (`#story-name`
// focused after the open, the contract story-dialog.test.mjs stubs),
// `leaked` lists the press numbers that moved focus outside the open dialog,
// the wrap flags pin the trap's Tab wrap at both ends (real geometry the
// stub DOM cannot see — the trap filters focusables by `offsetParent`),
// `landings` carries each in-dialog focus landing's computed focus styles,
// and the Escape flags pin the close-and-restore contract: the dialog must
// close and focus must return to the opener.
export function dialogKeyboardProblems(page, viewport, flow, dialog = STORY_DIALOG) {
  const where = `${page} at a ${viewport.width}px viewport`;
  const problems = [];
  if (flow.missing?.length) {
    problems.push(`${where}: the markup no longer carries ${flow.missing.join(", ")} — the keyboard dialog step cannot run`);
    return problems;
  }
  if (!flow.opened) {
    problems.push(`${where}: clicking ${dialog.open} does not open the story dialog — the keyboard step cannot run (the #216 dead-opener shape)`);
    return problems;
  }
  if (!flow.focusedOnOpen) {
    problems.push(`${where}: opening the story dialog does not focus ${dialog.fields.name} — the focus-on-open contract is broken`);
  }
  for (const press of flow.leaked ?? []) {
    problems.push(`${where}: Tab ${press} moves focus outside the open story dialog — the focus trap is broken`);
  }
  if (!flow.wrappedForward) {
    problems.push(`${where}: Tab from the dialog's last focusable control does not wrap to its first — the trap's forward wrap is broken`);
  }
  if (!flow.wrappedBackward) {
    problems.push(`${where}: Shift+Tab from the dialog's first focusable control does not wrap to its last — the trap's backward wrap is broken`);
  }
  problems.push(
    ...(flow.landings ?? [])
      .filter((landing) => !focusIndicated(landing))
      .map((landing) => `${where}: ${landing.label} shows no visible focus indication when keyboard-focused (outline ${JSON.stringify(landing.outlineWidth)} ${JSON.stringify(landing.outlineStyle)}, no box-shadow) — the focus styles are broken (the #506 shape)`),
  );
  if (!flow.escapeClosed) {
    problems.push(`${where}: Escape does not close the story dialog`);
  }
  if (!flow.focusRestored) {
    problems.push(`${where}: focus does not return to ${dialog.open} after Escape closes the dialog — the opener is not re-focused`);
  }
  return problems;
}

// One problem per way the ACMM tablist's keyboard operation can fail in a
// real browser (#506). `flow` is what the browser reports after Tab-walking
// to a level button and driving the tablist without a pointer:
//   { missing, reached, tabs, focus, arrowMoved, arrowFocused, entered }
// where `reached` means a real Tab walk landed focus on a level button (the
// tablist's roving tabindex keeps exactly one tab in the tab order, so this
// alone proves the tablist is keyboard-reachable), `tabs` counts the presses
// it took, `focus` carries the focused tab's computed focus styles,
// `arrowMoved`/`arrowFocused` pin ArrowRight moving the selection and the
// focus (the roving tabindex), and `entered` — { selected, panelActive,
// panelHidden } — pins Enter activating the focused level's panel, the same
// composition contract acmmProblems asserts for a pointer click.
export function acmmKeyboardProblems(page, viewport, flow, acmm = ACMM, keyboard = KEYBOARD) {
  const where = `${page} at a ${viewport.width}px viewport`;
  const problems = [];
  if (flow.missing?.length) {
    problems.push(`${where}: the markup no longer carries ${flow.missing.join(", ")} — the ACMM keyboard step cannot run`);
    return problems;
  }
  if (!flow.reached) {
    problems.push(`${where}: Tab never reaches an ACMM level button within ${keyboard.acmmMaxTabs} presses — the tablist is not keyboard-reachable (the #506 shape)`);
    return problems;
  }
  if (!focusIndicated(flow.focus)) {
    problems.push(`${where}: ${flow.focus?.label} shows no visible focus indication when keyboard-focused (outline ${JSON.stringify(flow.focus?.outlineWidth)} ${JSON.stringify(flow.focus?.outlineStyle)}, no box-shadow) — the focus styles are broken (the #506 shape)`);
  }
  if (!flow.arrowMoved) {
    problems.push(`${where}: ArrowRight on a level button does not move the tablist's selection — the tablist's keyboard navigation is broken`);
  }
  if (!flow.arrowFocused) {
    problems.push(`${where}: ArrowRight does not move focus to the newly selected level button — the roving tabindex is broken`);
  }
  if (!flow.entered?.selected) {
    problems.push(`${where}: Enter on a level button does not select it — the tablist cannot be activated from the keyboard`);
  }
  if (!flow.entered?.panelActive || flow.entered?.panelHidden !== "false") {
    problems.push(`${where}: Enter on a level button does not reveal its detail panel — the tablist cannot be activated from the keyboard (the #506 shape)`);
  }
  return problems;
}

// Renders every page at every viewport in every engine and color scheme
// through `driver` and returns the list of layout problems (empty when the
// layout is clean). `driver.openPage(page, viewport, engine, scheme)` resolves
// to a handle with `schemeMarker()`, `overflowMetrics()`,
// `focusWalk(keyboard)`, `carouselReach(carousel)`,
// `dialogKeyboardFlow(storyDialog)`, `dialogFlow(storyDialog)`,
// `acmmTablist(acmm)`, `acmmKeyboardFlow(acmm, keyboard)`,
// `heroVisibility(hero)`, `runtimeErrors()` and `close()` — the keyboard step
// of a pair runs before its pointer twin: the pointer dialog flow leaves the
// dialog open (a second showModal() would throw), and the pointer tablist
// flow's synthetic click lands focus on the tab it activated, past which a
// forward Tab walk cannot reach the tablist. The keyboard
// steps are skipped entirely when `keyboard` is null. After each engine's
// matrix, `driver.openMotionPage(page, viewport, engine, motion)` resolves to
// a handle with `motionFlow(motion)`, `runtimeErrors()` and `close()` for the
// default-motion render (#491) — skipped when the motion config's page,
// viewport or scheme is configured away, or when `motion` is null. After the
// engine NO_JS names' matrix and motion render, `driver.openNoJsPage(page,
// viewport, engine, scheme, noJs)` resolves to a handle with
// `noJsFlow(noJs)`, `overflowMetrics()`, `runtimeErrors()` and `close()` for
// the no-JavaScript render (#489) — one context per page, viewport and
// scheme, skipped when `noJs` is null or its engine is not in the engine
// list.
// scripts/ viewport-layout.test.mjs drives a fake one; the CLI block below
// drives a real browser for each engine in ENGINES through the same interface.
// Every problem is prefixed with the engine that reported it, so a failing run
// names the engine whose rendering broke (#453) — the whole point of rendering
// more than one.
export async function runGate(
  driver,
  { engines = ENGINES, pages = PAGES, viewports = VIEWPORTS, schemes = SCHEMES, carousel = CAROUSEL, storyDialog = STORY_DIALOG, acmm = ACMM, hero = HERO, schemeMarker = SCHEME_MARKER, motion = MOTION, noJs = NO_JS, keyboard = KEYBOARD } = {},
) {
  const problems = [];
  for (const engine of engines) {
    const forEngine = (found) => found.map((problem) => `[${engine.name}] ${problem}`);
    for (const page of pages) {
      for (const viewport of viewports) {
        for (const scheme of schemes) {
          const handle = await driver.openPage(page, viewport, engine, scheme);
          try {
            // Read first: a broken scheme emulation invalidates every other
            // measurement the combination reports, so it is named before them.
            if (schemeMarker.pages.includes(page)) {
              problems.push(...forEngine(schemeProblems(page, viewport, scheme, await handle.schemeMarker())));
            }
            problems.push(...forEngine(overflowProblems(page, viewport, await handle.overflowMetrics())));
            // The Tab walk runs before the scripted flows mutate the page (the
            // dialog flow leaves the dialog open), so it samples the focus
            // order and focus styles of the settled page (#506).
            if (keyboard) {
              problems.push(...forEngine(focusVisibilityProblems(page, viewport, await handle.focusWalk(keyboard))));
            }
            if (page === carousel.page && carousel.viewportNames.includes(viewport.name)) {
              problems.push(...forEngine(carouselProblems(page, viewport, await handle.carouselReach(carousel))));
            }
            if (keyboard && page === storyDialog.page && storyDialog.viewportNames.includes(viewport.name)) {
              problems.push(...forEngine(dialogKeyboardProblems(page, viewport, await handle.dialogKeyboardFlow(storyDialog), storyDialog)));
            }
            if (page === storyDialog.page && storyDialog.viewportNames.includes(viewport.name)) {
              problems.push(...forEngine(dialogProblems(page, viewport, await handle.dialogFlow(storyDialog), storyDialog)));
            }
            if (keyboard && page === acmm.page && acmm.viewportNames.includes(viewport.name)) {
              problems.push(...forEngine(acmmKeyboardProblems(page, viewport, await handle.acmmKeyboardFlow(acmm, keyboard), acmm, keyboard)));
            }
            if (page === acmm.page && acmm.viewportNames.includes(viewport.name)) {
              problems.push(...forEngine(acmmProblems(page, viewport, await handle.acmmTablist(acmm), acmm)));
            }
            if (page === hero.page && hero.viewportNames.includes(viewport.name)) {
              problems.push(...forEngine(heroProblems(page, viewport, await handle.heroVisibility(hero))));
            }
            // Read last, so errors thrown by handlers the carousel, dialog, ACMM
            // and hero steps fire are collected with the page's own load-time
            // ones (#449).
            problems.push(...forEngine(runtimeErrorProblems(page, viewport, await handle.runtimeErrors())));
          } finally {
            await handle.close();
          }
        }
      }
    }
    // The default-motion render (#491), after that engine's matrix: one extra
    // context per engine, on the page, viewport and scheme MOTION names —
    // skipped when any of them is configured away, so the narrowed-matrix
    // tests below never open it by accident. The projects-carousel assertions
    // run only on the engines MOTION.projectsEngines names: headless Firefox
    // ignores programmatic smooth scrolls, so its projects track never moves
    // and measuring reach or pause there would report the harness, not the
    // page — the hero assertions need no scrolling and run everywhere.
    // The hero and the projects carousel live on different pages (#517), so
    // the render is split: the hero page is rendered for the hero assertions on
    // every engine, the projects page for the projects assertions on the
    // engines that can measure them.
    if (motion && schemes.includes(motion.scheme) && viewports.some((one) => one.name === motion.viewportName)) {
      const viewport = viewports.find((one) => one.name === motion.viewportName);
      const projectsHere = motion.projectsEngines.includes(engine.name);
      const renders = [
        { page: motion.page, heroAssessed: true, projectsAssessed: false },
        { page: motion.projectsPage, heroAssessed: false, projectsAssessed: projectsHere },
      ].filter((render) => pages.includes(render.page) && (render.heroAssessed || render.projectsAssessed));
      for (const render of renders) {
        const engineMotion = { ...motion, heroAssessed: render.heroAssessed, projectsAssessed: render.projectsAssessed };
        const handle = await driver.openMotionPage(render.page, viewport, engine, engineMotion);
        try {
          problems.push(...forEngine(motionProblems(render.page, viewport, await handle.motionFlow(engineMotion), engineMotion)));
          problems.push(...forEngine(runtimeErrorProblems(render.page, viewport, await handle.runtimeErrors())));
        } finally {
          await handle.close();
        }
      }
    }
    // The no-JavaScript render (#489), still on the engine NO_JS names: one
    // extra context per page, viewport and scheme with scripts disabled, so
    // the static-CSS fallback layout composes. Every context the matrix above
    // opens runs scripts, so without this pass the no-JS state — what every
    // visitor whose JavaScript is blocked, slow or failing gets — never
    // renders anywhere. An engine list without NO_JS's engine skips the pass
    // whole, and `noJs: null` opts it out entirely, the way `motion: null`
    // does. The class marker is read first: a context whose scripts ran
    // invalidates every other measurement the combination reports, so it is
    // named before them; runtime errors are read last, as in the matrix.
    if (noJs && engine.name === noJs.engine) {
      for (const page of pages) {
        for (const viewport of viewports) {
          for (const scheme of schemes) {
            const handle = await driver.openNoJsPage(page, viewport, engine, scheme, noJs);
            try {
              problems.push(...forEngine(noJsProblems(page, viewport, await handle.noJsFlow(noJs), noJs)));
              problems.push(...forEngine(overflowProblems(page, viewport, await handle.overflowMetrics(), " without JavaScript")));
              problems.push(...forEngine(runtimeErrorProblems(page, viewport, await handle.runtimeErrors())));
            } finally {
              await handle.close();
            }
          }
        }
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
    console.error(`Then install the browsers it drives: npx playwright install ${ENGINES.map((engine) => engine.install).join(" ")}`);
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
    // One browser per engine in ENGINES: `name` is the property Playwright
    // exports, so playwright[engine.name].launch() is that engine's launcher —
    // and an engine the install step left out fails here, loudly, instead of
    // the gate silently rendering fewer engines than ENGINES lists.
    const browsers = new Map();
    // The palette token each emulated scheme must paint on body (#470), read
    // once from the stylesheet the marker pages link. A missing or non-hex
    // token yields null and the marker step reports it, so a stylesheet edit
    // cannot leave the scheme assertion silently comparing nothing.
    const palettes = paletteBackgrounds(readFileSync(join(ROOT, "style.css"), "utf8"), SCHEME_MARKER.token);
    // One context + tab per render, shared by the matrix pages, the
    // default-motion render (#491) and the no-JavaScript render (#489): the
    // runtime-error collectors are attached
    // before navigation (#449) and fonts are waited for after it (they change
    // text width), so every handle measures the same settled page.
    const openTab = async (page, viewport, engine, scheme, reducedMotion, javaScriptEnabled = true) => {
      const browser = browsers.get(engine.name);
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: PAGE_HEIGHT },
        reducedMotion,
        // The emulated color scheme (#470): Playwright defaults this option
        // to 'light', and the site's dark palette is what dark-mode OS
        // visitors see, so every combination renders once per scheme.
        colorScheme: scheme,
        // The no-JavaScript render (#489): the one set of contexts that
        // disable scripts, so the html element keeps its no-js class and
        // the static-CSS fallback layout composes.
        javaScriptEnabled,
      });
      // The layout does not depend on third-party content (off-site avatars
      // carry width/height attributes); aborting those requests keeps the run
      // hermetic and the load event fast.
      await context.route("**/*", (route) =>
        route.request().url().startsWith(origin) ? route.continue() : route.abort(),
      );
      const tab = await context.newPage();
      const runtimeErrors = attachRuntimeErrorCollectors(tab, origin, PROJECT_SITE_PREFIXES, engine.ignoredConsole);
      await tab.goto(`${origin}/${page}`, { waitUntil: "load" });
      await tab.evaluate(() => document.fonts.ready.then(() => true)); // fonts change text width
      return { context, tab, runtimeErrors };
    };
    const driver = {
      async openPage(page, viewport, engine, scheme) {
        // The matrix contexts pin reducedMotion: "reduce" — the carousel
        // scrolls instantly (behavior "auto") and auto-advance is off, so the
        // layout matrix stays deterministic. The default-motion render
        // (#491) is the one context that opts out, through openMotionPage.
        const { context, tab, runtimeErrors } = await openTab(page, viewport, engine, scheme, "reduce");
        return {
          async runtimeErrors() {
            return runtimeErrors();
          },
          async schemeMarker() {
            // The marker that proves the emulated scheme took effect (#470):
            // body's computed background-color, which the palette's --bg token
            // paints on the stylesheet pages, compared against that scheme's
            // own token by schemeProblems — a run whose emulation silently
            // snapped back to one scheme paints the other scheme's color and
            // fails here.
            const marker = await tab.evaluate((selector) => getComputedStyle(document.querySelector(selector)).backgroundColor, SCHEME_MARKER.body);
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: body background ${marker}`);
            return { background: marker, expected: palettes[scheme] };
          },
          async overflowMetrics() {
            const metrics = await tab.evaluate(() => ({
              scrollWidth: document.documentElement.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
            }));
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: document ${metrics.scrollWidth}px wide, viewport ${metrics.clientWidth}px`);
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
          // The Tab walk (#506): presses real Tab keys and records every
          // element focus lands on, with its computed focus styles — the
          // real-DOM focus order and :focus-visible cascade no stub-DOM
          // harness can render. The walk stops early once focus reaches body
          // again (past the page's last focusable — 404.html carries only
          // two) or stops moving, so short pages do not burn their press
          // budget. `window.__hiveWalkPrev` carries the previous landing so
          // "focus stopped moving" is detected by element identity, not by
          // label (nav links share theirs).
          async focusWalk(keyboard) {
            const landings = [];
            for (let i = 0; i < keyboard.walkMaxTabs; i++) {
              await tab.keyboard.press("Tab");
              const landing = await tab.evaluate(() => {
                const el = document.activeElement;
                const moved = el !== window.__hiveWalkPrev;
                window.__hiveWalkPrev = el;
                if (!el || el === document.body || !moved) return null;
                const style = getComputedStyle(el);
                return {
                  label: el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : ""),
                  outlineWidth: style.outlineWidth,
                  outlineStyle: style.outlineStyle,
                  boxShadow: style.boxShadow,
                };
              });
              if (!landing) break;
              landings.push(landing);
            }
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: Tab walk focused ${landings.length} control(s)`);
            return { landings };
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
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: carousel current slide ${reach.current + 1}/${reach.slideCount}, scrolled ${reach.scrollLeft}/${reach.maxScrollLeft}px`);
            return reach;
          },
          // The story dialog's keyboard operation (#506): opens the dialog,
          // then drives it with real key presses — Tab through every
          // focusable it traps, the wrap at both ends, and Escape's
          // close-and-restore contract. The opener is focused before the
          // click so the trap's restore target is deterministic (a synthetic
          // el.click() moves no focus). The first/last focusable marks use
          // the same selector and offsetParent filter the page script's
          // trapFocus uses, so the wrap assertions test the ring the trap
          // actually wraps; the selector is pinned to the markup by the
          // self-test. If Escape fails to close the dialog, it is closed
          // directly so the pointer dialog flow that follows can open it
          // again (a second showModal() on an open dialog throws).
          async dialogKeyboardFlow(dialog) {
            const flow = { missing: [], opened: false, focusedOnOpen: false, leaked: [], wrappedForward: false, wrappedBackward: false, escapeClosed: false, focusRestored: false, landings: [] };
            flow.missing = await tab.evaluate((dlg) => [dlg.open, dlg.dialog, dlg.fields.name].filter((selector) => !document.querySelector(selector)), dialog);
            if (flow.missing.length) return flow;
            await tab.evaluate((selector) => document.querySelector(selector).focus(), dialog.open);
            await tab.evaluate((selector) => document.querySelector(selector).click(), dialog.open);
            flow.opened = await tab.evaluate((selector) => document.querySelector(selector).open === true, dialog.dialog);
            if (!flow.opened) return flow;
            try {
              // The script focuses #story-name from a setTimeout(0), so wait
              // for it bounded rather than assuming the click's roundtrip
              // was long enough.
              await tab.waitForFunction((selector) => document.activeElement === document.querySelector(selector), dialog.fields.name, { timeout: 2000 });
              flow.focusedOnOpen = true;
            } catch {
              // The verdict is flow.focusedOnOpen; the walk still runs.
            }
            const focusableCount = await tab.evaluate((dlg) => {
              const modal = document.querySelector(dlg.dialog);
              const selector = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
              const items = Array.from(modal.querySelectorAll(selector)).filter((el) => el.offsetParent !== null || el === document.activeElement);
              window.__hiveDialogFirst = items[0] ?? null;
              window.__hiveDialogLast = items[items.length - 1] ?? null;
              return items.length;
            }, dialog);
            if (focusableCount > 0) {
              // Walk forward until focus wraps from the last control back to
              // the first; every landing must stay inside the dialog.
              let sawLast = false;
              for (let press = 1; press <= focusableCount + 2; press++) {
                await tab.keyboard.press("Tab");
                const landing = await tab.evaluate(() => {
                  const el = document.activeElement;
                  const style = getComputedStyle(el);
                  return {
                    inside: Boolean(el.closest("dialog")),
                    onFirst: el === window.__hiveDialogFirst,
                    onLast: el === window.__hiveDialogLast,
                    label: el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : ""),
                    outlineWidth: style.outlineWidth,
                    outlineStyle: style.outlineStyle,
                    boxShadow: style.boxShadow,
                  };
                });
                if (!landing.inside) flow.leaked.push(press);
                else flow.landings.push(landing);
                if (landing.onLast) sawLast = true;
                if (sawLast && landing.onFirst) {
                  flow.wrappedForward = true;
                  break;
                }
              }
              if (flow.wrappedForward) {
                await tab.keyboard.press("Shift+Tab");
                flow.wrappedBackward = await tab.evaluate(() => document.activeElement === window.__hiveDialogLast);
              }
            }
            await tab.keyboard.press("Escape");
            const closed = await tab.evaluate((dlg) => {
              const modal = document.querySelector(dlg.dialog);
              const focusRestored = document.activeElement === document.querySelector(dlg.open);
              if (modal.open) modal.close();
              return { escapeClosed: !modal.open, focusRestored };
            }, dialog);
            flow.escapeClosed = closed.escapeClosed;
            flow.focusRestored = closed.focusRestored;
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: story dialog keyboard ${flow.focusedOnOpen ? "focused on open" : "did not focus on open"}, ${flow.leaked.length ? "focus escaped the trap" : "focus trapped"}, forward wrap ${flow.wrappedForward ? "ok" : "broken"}, backward wrap ${flow.wrappedBackward ? "ok" : "broken"}, Escape ${flow.escapeClosed ? "closed" : "did not close"}${flow.focusRestored ? " and restored focus" : ""}`);
            return flow;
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
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: story dialog ${flow.opened ? `open at ${flow.box.width}x${flow.box.height}px` : "did not open"}, validation ${flow.errorText === dialog.validationMessage ? "shown" : "not shown"}, prefilled issue ${flow.issueUrl ? "opened" : "not opened"}`);
            return flow;
          },
          async acmmTablist(acmm) {
            const tablist = await tab.evaluate(async (cfg) => {
              const flow = { missing: [], activated: false, activeBox: { width: 0, height: 0 }, activeOpacity: null, activePointerEvents: null, previousOpacity: null, previousPointerEvents: null };
              flow.missing = [cfg.root, cfg.level, cfg.tab, cfg.panel].filter((selector) => !document.querySelector(selector));
              if (flow.missing.length) return flow;
              const root = document.querySelector(cfg.root);
              const levels = Array.from(root.querySelectorAll(cfg.level));
              const panels = Array.from(root.querySelectorAll(cfg.panel));
              const tabs = levels.map((level) => level.querySelector(cfg.tab));
              const clickIndex = cfg.activateLevel - 1;
              if (!tabs[clickIndex] || !panels[clickIndex]) {
                flow.missing = [`level ${cfg.activateLevel}`];
                return flow;
              }
              const frame = () => new Promise((painted) => requestAnimationFrame(() => painted()));
              // The panel the markup initially marks active (level 1); the
              // step activates a different level, so this one must hide.
              const previousIndex = panels.findIndex((panel) => panel.classList.contains(cfg.activeClass));
              tabs[clickIndex].click();
              // Let the panels' opacity transition finish before visibility is
              // read. A fixed sleep alone is racy (WebKit at 320px read opacity
              // 0 with the 0.3s transition not yet run), so after the settle
              // delay wait, bounded, for the panels' running animations to end;
              // a broken reveal rule still reads its true computed value.
              await new Promise((settled) => setTimeout(settled, cfg.settleMs));
              await frame();
              const deadline = performance.now() + 3000;
              while (performance.now() < deadline) {
                const running = [panels[clickIndex], panels[previousIndex]].filter(Boolean)
                  .flatMap((panel) => panel.getAnimations())
                  .filter((animation) => animation.playState !== "finished");
                if (!running.length) break;
                await Promise.allSettled(running.map((animation) => animation.finished));
                await frame();
              }
              const active = panels[clickIndex];
              flow.activated = tabs[clickIndex].getAttribute("aria-selected") === "true" && active.classList.contains(cfg.activeClass);
              const rect = active.getBoundingClientRect();
              const style = getComputedStyle(active);
              flow.activeBox = { width: Math.round(rect.width), height: Math.round(rect.height) };
              flow.activeOpacity = parseFloat(style.opacity);
              flow.activePointerEvents = style.pointerEvents;
              if (previousIndex !== -1 && previousIndex !== clickIndex) {
                const previous = getComputedStyle(panels[previousIndex]);
                flow.previousOpacity = parseFloat(previous.opacity);
                flow.previousPointerEvents = previous.pointerEvents;
              }
              return flow;
            }, acmm);
            console.log(
              `[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: ACMM level ${acmm.activateLevel} ${tablist.activated ? `activated at ${tablist.activeBox.width}x${tablist.activeBox.height}px, opacity ${tablist.activeOpacity}` : "did not activate"}`,
            );
            return tablist;
          },
          // The ACMM tablist's keyboard operation (#506): Tab-walks to a
          // level button (the roving tabindex keeps exactly the active tab
          // in the tab order, so reaching one at all proves the tablist is
          // keyboard-reachable), then drives it without a pointer —
          // ArrowRight must move the selection and the focus, Enter must
          // activate the focused level's panel. Runs BEFORE the pointer
          // acmmTablist step: that step's synthetic click lands focus on the
          // clicked tab (in Chromium), and a forward walk started on the
          // tablist presses past it — the walk needs focus still ahead of
          // the tablist, where the Tab-walk step above leaves it. The
          // keyboard assertions are relative (selection moved, focused tab
          // selected), so they hold from whichever level is active.
          async acmmKeyboardFlow(acmm, keyboard) {
            const flow = { missing: [], reached: false, tabs: 0, focus: null, arrowMoved: false, arrowFocused: false, entered: null };
            flow.missing = await tab.evaluate((cfg) => [cfg.root, cfg.tab, cfg.panel].filter((selector) => !document.querySelector(selector)), acmm);
            if (flow.missing.length) return flow;
            for (let press = 1; press <= keyboard.acmmMaxTabs; press++) {
              await tab.keyboard.press("Tab");
              const step = await tab.evaluate((cfg) => {
                const el = document.activeElement;
                const moved = el !== window.__hiveWalkPrev;
                window.__hiveWalkPrev = el;
                if (!el || el === document.body || !moved) return null;
                if (!el.closest(cfg.tab)) return { onTab: false };
                const style = getComputedStyle(el);
                return {
                  onTab: true,
                  label: el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : ""),
                  outlineWidth: style.outlineWidth,
                  outlineStyle: style.outlineStyle,
                  boxShadow: style.boxShadow,
                };
              }, acmm);
              flow.tabs = press;
              if (!step) break;
              if (step.onTab) {
                flow.reached = true;
                flow.focus = step;
                break;
              }
            }
            if (flow.reached) {
              const before = await tab.evaluate((cfg) => document.querySelector(`${cfg.tab}[aria-selected='true']`)?.id ?? null, acmm);
              await tab.keyboard.press("ArrowRight");
              const after = await tab.evaluate((cfg) => {
                const selected = document.querySelector(`${cfg.tab}[aria-selected='true']`);
                return { selectedId: selected ? selected.id : null, focusIsSelected: document.activeElement === selected };
              }, acmm);
              flow.arrowMoved = Boolean(after.selectedId) && after.selectedId !== before;
              flow.arrowFocused = after.focusIsSelected;
              await tab.keyboard.press("Enter");
              flow.entered = await tab.evaluate((cfg) => {
                const el = document.activeElement;
                const tab = el && el.closest ? el.closest(cfg.tab) : null;
                if (!tab) return { selected: false, panelActive: false, panelHidden: null };
                const tabs = Array.from(document.querySelectorAll(cfg.tab));
                const panels = Array.from(document.querySelectorAll(cfg.panel));
                const panel = panels[tabs.indexOf(tab)];
                return {
                  selected: tab.getAttribute("aria-selected") === "true",
                  panelActive: Boolean(panel) && panel.classList.contains(cfg.activeClass),
                  panelHidden: panel ? panel.getAttribute("aria-hidden") : null,
                };
              }, acmm);
            }
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: ACMM tablist ${flow.reached ? `reached by Tab after ${flow.tabs} press(es), ArrowRight ${flow.arrowMoved ? "moved the selection" : "did not move the selection"}, Enter ${flow.entered?.panelActive ? "activated the panel" : "did not activate the panel"}` : `not reachable within ${keyboard.acmmMaxTabs} Tab presses`}`);
            return flow;
          },
          async heroVisibility(hero) {
            const visibility = await tab.evaluate((cfg) => {
              const flow = { missing: [], slideCount: 0, visible: [] };
              flow.missing = [cfg.root, cfg.slide].filter((selector) => !document.querySelector(selector));
              if (flow.missing.length) return flow;
              const root = document.querySelector(cfg.root);
              const slides = Array.from(root.querySelectorAll(cfg.slide));
              flow.slideCount = slides.length;
              flow.visible = slides
                .map((slide, index) => ({ index, rect: slide.getBoundingClientRect() }))
                .filter((slide) => slide.rect.width > 0 && slide.rect.height > 0)
                .map((slide) => ({ index: slide.index, width: Math.round(slide.rect.width), height: Math.round(slide.rect.height) }));
              return flow;
            }, hero);
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: hero shows ${visibility.visible.length}/${visibility.slideCount} slide(s) at a visible size`);
            return visibility;
          },
          async close() {
            await context.close();
          },
        };
      },
      // The default-motion render (#491): the one context that renders
      // prefers-reduced-motion: no-preference, where the hero auto-rotates,
      // the projects track scrolls smoothly and both carousels pause on
      // hover. Every wait is bounded by MOTION's timing fields, so a stalled
      // timer fails the gate instead of hanging it.
      async openMotionPage(page, viewport, engine, motion) {
        const { context, tab, runtimeErrors } = await openTab(page, viewport, engine, motion.scheme, motion.reducedMotion);
        return {
          async runtimeErrors() {
            return runtimeErrors();
          },
          async motionFlow(cfg) {
            const flow = await tab.evaluate(async (cfg) => {
              const flow = { missing: [], emulated: false, heroAdvances: -1, heroHeldOnHover: false, projectsHeldOnHover: false, heroResumedAfterHover: false, projectsResumedAfterHover: false, reach: null, heroAssessed: cfg.heroAssessed !== false, projectsAssessed: cfg.projectsAssessed !== false };
              const wanted = [];
              if (flow.heroAssessed) wanted.push(cfg.heroRoot, cfg.heroSlide);
              if (flow.projectsAssessed) wanted.push(cfg.carouselRoot, cfg.carouselTrack, cfg.carouselSlide, cfg.carouselNext, cfg.carouselControls);
              flow.missing = wanted.filter((selector) => !document.querySelector(selector));
              if (flow.missing.length) return flow;
              // The marker that proves the motion emulation took effect: under
              // a no-preference context the reduce query must not match — a
              // context that silently snapped back to "reduce" reports true
              // and fails the gate, the same guard the scheme marker (#470)
              // plays for the palettes.
              flow.emulated = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
              const wait = (ms) => new Promise((done) => setTimeout(done, ms));
              const assessHero = flow.heroAssessed;
              const assessProjects = flow.projectsAssessed;
              const heroSlides = assessHero ? Array.from(document.querySelector(cfg.heroRoot).querySelectorAll(cfg.heroSlide)) : [];
              const heroIndex = () => heroSlides.findIndex((slide) => !slide.hidden);
              const projectsSlides = assessProjects ? Array.from(document.querySelector(cfg.carouselRoot).querySelectorAll(cfg.carouselSlide)) : [];
              const projectsIndex = () => projectsSlides.findIndex((slide) => slide.classList.contains(cfg.carouselCurrentClass));
              // 1. The hero must auto-advance exactly one slide: wait, bounded,
              //    for the first advance, then guard a window short of one
              //    interval during which a second advance means the timer
              //    double-fires. A stalled timer fails the bounded wait.
              const start = heroIndex();
              if (assessHero && start !== -1) {
                let advanced = false;
                let deadline = performance.now() + cfg.advanceTimeoutMs;
                while (performance.now() < deadline) {
                  if (heroIndex() !== start) {
                    advanced = true;
                    break;
                  }
                  await wait(100);
                }
                if (!advanced) {
                  flow.heroAdvances = 0;
                } else {
                  const afterFirst = heroIndex();
                  const guardUntil = performance.now() + cfg.doubleFireGuardMs;
                  while (performance.now() < guardUntil && heroIndex() === afterFirst) await wait(100);
                  flow.heroAdvances = heroIndex() === afterFirst ? 1 : 2;
                }
              }
              // 2. Auto-advance must hold while the pointer is inside: hover
              //    the hero root and, where its smooth scroll can be measured,
              //    the projects controls too (the #271 shape — the controls
              //    once sat outside the pause listener's scope), wait past one
              //    interval of either carousel, and read whether either moved.
              const heroAtHover = heroIndex();
              const projectsAtHover = projectsIndex();
              if (assessHero) document.querySelector(cfg.heroRoot).dispatchEvent(new MouseEvent("mouseenter"));
              if (assessProjects) document.querySelector(cfg.carouselControls).dispatchEvent(new MouseEvent("mouseenter"));
              await wait(cfg.pauseProofMs);
              if (assessHero) flow.heroHeldOnHover = heroIndex() === heroAtHover;
              if (assessProjects) flow.projectsHeldOnHover = projectsIndex() === projectsAtHover;
              if (assessHero) document.querySelector(cfg.heroRoot).dispatchEvent(new MouseEvent("mouseleave"));
              if (assessProjects) document.querySelector(cfg.carouselControls).dispatchEvent(new MouseEvent("mouseleave"));
              // 3. ... and resume once the pointer leaves: the carousels
              //    restart their intervals, so each must advance again within
              //    the bounded wait.
              let deadline = performance.now() + cfg.advanceTimeoutMs;
              while (performance.now() < deadline && ((assessHero && heroIndex() === heroAtHover) || (assessProjects && projectsIndex() === projectsAtHover))) await wait(100);
              if (assessHero) flow.heroResumedAfterHover = heroIndex() !== heroAtHover;
              if (assessProjects) flow.projectsResumedAfterHover = projectsIndex() !== projectsAtHover;
              // 4. The projects carousel must still reach its last slide
              //    through the script's smooth-scroll path — the #408
              //    assertion, here composed with the real behavior: "smooth"
              //    scrollTo the script performs only under no-preference. The
              //    pointer holds the carousel still (a resumed auto-advance
              //    would race the clicks), and Next is clicked until the last
              //    slide is current — bounded, because the earlier steps have
              //    left `current` wherever auto-advance paused it, not at the
              //    first slide the reduce-motion matrix starts from. The track
              //    is given time to stop moving before the final read.
              if (assessProjects) {
                const track = document.querySelector(cfg.carouselTrack);
                const maxScrollLeft = track.scrollWidth - track.clientWidth;
                const reach = { scrollable: maxScrollLeft > 1, slideCount: projectsSlides.length, current: -1, scrollLeft: track.scrollLeft, maxScrollLeft };
                if (reach.scrollable) {
                  const settled = async () => {
                    let still = 0;
                    let lastLeft = track.scrollLeft;
                    const until = performance.now() + 3000;
                    while (performance.now() < until && still < 3) {
                      await wait(100);
                      if (track.scrollLeft === lastLeft) still += 1;
                      else {
                        still = 0;
                        lastLeft = track.scrollLeft;
                      }
                    }
                  };
                  const root = document.querySelector(cfg.carouselRoot);
                  root.dispatchEvent(new MouseEvent("mouseenter"));
                  const next = document.querySelector(cfg.carouselNext);
                  let clicks = 0;
                  while (projectsIndex() !== projectsSlides.length - 1 && clicks < projectsSlides.length * 2) {
                    next.click();
                    clicks += 1;
                    await wait(cfg.smoothSettleMs);
                  }
                  await settled();
                  reach.current = projectsIndex();
                  reach.scrollLeft = track.scrollLeft;
                  root.dispatchEvent(new MouseEvent("mouseleave"));
                }
                flow.reach = reach;
              }
              return flow;
            }, motion);
            const heroLog = flow.heroAssessed ? `hero advanced ${flow.heroAdvances} slide(s), held on hover ${flow.heroHeldOnHover ? "yes" : "no"}, resumed after hover ${flow.heroResumedAfterHover ? "yes" : "no"}` : "";
            const projectsLog = flow.projectsAssessed ? `projects held on hover ${flow.projectsHeldOnHover ? "yes" : "no"}, resumed ${flow.projectsResumedAfterHover ? "yes" : "no"}, reached ${flow.reach && flow.reach.scrollable ? `${flow.reach.current + 1}/${flow.reach.slideCount}` : "an unscrollable track"}` : "";
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${motion.scheme} color scheme under default motion: ${[heroLog, projectsLog].filter(Boolean).join(", ")}`);
            return flow;
          },
          async close() {
            await context.close();
          },
        };
      },
      // The no-JavaScript render (#489): the one set of contexts that
      // disable scripts, so the html element keeps its no-js class and the
      // static-CSS fallback layout — what every visitor whose JavaScript is
      // blocked, slow or failing gets — actually composes. No page script
      // runs, so there is nothing to drive: the step only measures what the
      // stylesheet lays out on its own.
      async openNoJsPage(page, viewport, engine, scheme, noJs) {
        const { context, tab, runtimeErrors } = await openTab(page, viewport, engine, scheme, "reduce", false);
        return {
          async runtimeErrors() {
            return runtimeErrors();
          },
          async overflowMetrics() {
            const metrics = await tab.evaluate(() => ({
              scrollWidth: document.documentElement.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
            }));
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme without JavaScript: document ${metrics.scrollWidth}px wide, viewport ${metrics.clientWidth}px`);
            return metrics;
          },
          async noJsFlow(cfg) {
            const flow = await tab.evaluate((cfg) => {
              const flow = {
                htmlClasses: document.documentElement.className,
                keptNoJs: document.documentElement.classList.contains(cfg.htmlClass),
                heroSlideCount: 0,
                heroVisible: [],
                heroControlsCount: 0,
                heroControlsVisible: 0,
                storyOpenerCount: 0,
                storyOpenerVisible: 0,
                panelCount: 0,
                panelVisible: 0,
                panelsOverlap: false,
              };
              const visible = (el) => {
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              };
              // The fallback hero: exactly the first slide must lay out —
              // the markup's `hidden` attributes on the later slides and
              // the .no-js .hero-slide:not(:first-child) rule each hide
              // them without any script.
              const heroSlides = Array.from(document.querySelectorAll(cfg.heroSlide));
              flow.heroSlideCount = heroSlides.length;
              flow.heroVisible = heroSlides
                .map((slide, index) => ({ index, rect: slide.getBoundingClientRect() }))
                .filter((slide) => slide.rect.width > 0 && slide.rect.height > 0)
                .map((slide) => ({ index: slide.index, width: Math.round(slide.rect.width), height: Math.round(slide.rect.height) }));
              // The hero controls and story openers are dead without their
              // scripts, so the .no-js display rules must keep them from
              // rendering at all.
              const controls = Array.from(document.querySelectorAll(cfg.heroControls));
              flow.heroControlsCount = controls.length;
              flow.heroControlsVisible = controls.filter(visible).length;
              const openers = Array.from(document.querySelectorAll(cfg.storyOpen));
              flow.storyOpenerCount = openers.length;
              flow.storyOpenerVisible = openers.filter(visible).length;
              // The ACMM level panels: without the js class every panel must
              // lay out in the acmm-details grid's normal flow — visible,
              // and stacked one after another rather than overlapped (the
              // .js scope is what stacks them on top of each other).
              const panels = Array.from(document.querySelectorAll(cfg.levelPanel));
              flow.panelCount = panels.length;
              flow.panelVisible = panels.filter(visible).length;
              flow.panelsOverlap = panels.some((panel, index) => {
                if (index === 0) return false;
                const rect = panel.getBoundingClientRect();
                const previous = panels[index - 1].getBoundingClientRect();
                return rect.top < previous.bottom - 1;
              });
              return flow;
            }, cfg);
            console.log(
              `[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme without JavaScript: html class ${JSON.stringify(flow.htmlClasses)}, hero ${flow.heroVisible.length}/${flow.heroSlideCount} slide(s) visible, controls ${flow.heroControlsVisible}/${flow.heroControlsCount} visible, story openers ${flow.storyOpenerVisible}/${flow.storyOpenerCount} visible, level panels ${flow.panelVisible}/${flow.panelCount} visible${flow.panelsOverlap ? " (overlapping)" : ""}`,
            );
            return flow;
          },
          async close() {
            await context.close();
          },
        };
      },
    };
    try {
      for (const engine of ENGINES) {
        browsers.set(engine.name, await playwright[engine.name].launch());
      }
      const problems = await runGate(driver);
      if (problems.length) {
        for (const problem of problems) console.error(`viewport-layout: ${problem}`);
        console.error(`viewport-layout: ${problems.length} problem(s) — layout or browser runtime error`);
        process.exitCode = 1;
      } else {
        console.log(`viewport-layout: ${ENGINES.length * PAGES.length * VIEWPORTS.length * SCHEMES.length} page/viewport/engine/scheme combination(s) rendered clean, plus ${ENGINES.length} default-motion render(s) (#491) and ${PAGES.length * VIEWPORTS.length * SCHEMES.length} no-JavaScript render(s) (#489)`);
      }
    } catch (error) {
      console.error(`viewport-layout: ${error && error.message ? error.message : error}`);
      process.exitCode = 1;
    } finally {
      for (const browser of browsers.values()) await browser.close();
      server.close();
    }
  }
}

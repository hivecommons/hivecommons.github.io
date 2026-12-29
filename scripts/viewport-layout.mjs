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
//      (would have caught #408), re-measured once in a fresh context when the
//      engine performed none of the scrolls the page's clicks requested, so a
//      transient headless-engine fault cannot fail the gate as a page
//      regression (#578), and counted from the first slide — the step clicks
//      the carousel's first dot and settles before the click-through and
//      records where the context had left the carousel, so the count cannot
//      inherit what the Tab walk's focusin or a late callback left behind
//      (#581);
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
//      Escape must close and restore focus to the opener); the ACMM tablist
//      must be reachable by Tab and operable with ArrowRight and Enter, no
//      pointer involved; and both carousels' controls must be reachable by
//      Tab and activatable with Enter and Space (#621) — every carousel flow
//      before this dispatched synthetic clicks, which fire the handler
//      whatever the element's focusability, so a control that stopped being
//      a focusable button or a handler that moved to pointer-only events
//      merged green while keyboard users could no longer operate the hero
//      or the projects carousel (WCAG 2.1.1).
//  11. the front door's first load stays inside the repository's weight
//      budget (#633) — delivered performance was the one visitor-experience
//      axis with no gate and, at zero visitor tracking (#480), no possible
//      real-user signal, while the front door's dominant cost is a
//      sibling-served iframe that deploys without pull requests. The render's
//      same-origin responses are summed and must fit the budget minus the
//      pinned allowance for that iframe, whose live size the availability
//      probe bounds separately (see viewport-layout_weight.mjs).
// The decision logic lives in the exported functions of this entry and the
// four modules it re-exports below, and is tested against a fake driver,
// zero dependencies, by scripts/viewport-layout.test.mjs. The browser is the
// gate's single dependency: CI's `viewport` job installs Playwright pinned
// (package.json / package-lock.json, rotated by Dependabot's npm ecosystem)
// and the browsers ENGINES names; locally, run
//   npm ci && npx playwright install chromium webkit firefox
// first (see README.md, Local preview and running the checks).
// Usage: node scripts/viewport-layout.mjs
//
// The gate is split across five modules (#553) so pull requests touching one
// step stop colliding on one 1410-line file; this entry re-exports every
// name, so the import path the test and CI use does not change:
//   viewport-layout_engines.mjs — the render matrix (pages, viewports,
//     engines, schemes) and its decision functions;
//   viewport-layout_hero.mjs — the page-step configs (hero carousel, story
//     dialog, ACMM tablist, no-JavaScript fallback) and their decision
//     functions;
//   viewport-layout_carousel.mjs — the carousel steps (projects-carousel
//     reach, default motion) and their decision functions;
//   viewport-layout_weight.mjs — the front door's first-load weight budget
//     (#633) and its decision function.
// This entry keeps the orchestration (runGate) and the real-browser CLI.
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

// The split's three modules: re-exported so every name stays importable from
// this entry, and imported for runGate's defaults and the CLI below.
export * from "./viewport-layout_engines.mjs";
export * from "./viewport-layout_carousel.mjs";
export * from "./viewport-layout_hero.mjs";
export * from "./viewport-layout_weight.mjs";
import {
  ENGINES,
  PAGES,
  VIEWPORTS,
  SCHEMES,
  SCHEME_MARKER,
  PAGE_HEIGHT,
  PROJECT_SITE_PREFIXES,
  attachRuntimeErrorCollectors,
  overflowProblems,
  paletteBackgrounds,
  runtimeErrorProblems,
  schemeProblems,
} from "./viewport-layout_engines.mjs";
import { CAROUSEL, CAROUSEL_KEYBOARD, MOTION, carouselKeyboardProblems, carouselProblems, engineWithheldScrolls, motionProblems } from "./viewport-layout_carousel.mjs";
import { ACMM, HERO, KEYBOARD, NO_JS, STORY_DIALOG, acmmKeyboardProblems, acmmProblems, dialogKeyboardProblems, dialogProblems, focusVisibilityProblems, heroProblems, noJsProblems } from "./viewport-layout_hero.mjs";
import { WEIGHT, firstLoadBudgetProblems } from "./viewport-layout_weight.mjs";

// Renders every page at every viewport in every engine and color scheme
// through `driver` and returns the list of layout problems (empty when the
// layout is clean). `driver.openPage(page, viewport, engine, scheme)` resolves
// to a handle with `transferredBytes()`, `schemeMarker()`,
// `overflowMetrics()`,
// `focusWalk(keyboard)`, `carouselKeyboardFlow(config, keyboard)`,
// `carouselReach(carousel)`,
// `dialogKeyboardFlow(storyDialog)`, `dialogFlow(storyDialog)`,
// `acmmTablist(acmm)`, `acmmKeyboardFlow(acmm, keyboard)`,
// `heroVisibility(hero)`, `runtimeErrors()` and `close()` — the keyboard step
// of a pair runs before its pointer twin: the pointer dialog flow leaves the
// dialog open (a second showModal() would throw), the pointer tablist flow's
// synthetic click lands focus on the tab it activated, past which a forward
// Tab walk cannot reach the tablist, and the carousel keyboard step must
// walk the controls before the reach step's click-through moves the track
// under it. The keyboard
// steps are skipped entirely when `keyboard` is null. A carousel reach that
// reports problems while the engine performed none of the scrolls the page's
// clicks requested is re-measured once through a second `openPage` of the
// same combination (#578) — the re-measured problems replace the first pass's.
// After each engine's matrix, `driver.openMotionPage(page, viewport, engine,
// motion)` resolves to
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
  { engines = ENGINES, pages = PAGES, viewports = VIEWPORTS, schemes = SCHEMES, carousel = CAROUSEL, carouselKeyboard = CAROUSEL_KEYBOARD, storyDialog = STORY_DIALOG, acmm = ACMM, hero = HERO, schemeMarker = SCHEME_MARKER, motion = MOTION, noJs = NO_JS, keyboard = KEYBOARD, weight = WEIGHT } = {},
) {
  const problems = [];
  for (const engine of engines) {
    const forEngine = (found) => found.map((problem) => `[${engine.name}] ${problem}`);
    for (const page of pages) {
      for (const viewport of viewports) {
        for (const scheme of schemes) {
          const handle = await driver.openPage(page, viewport, engine, scheme);
          try {
            // Read first: the front door's first-load weight (#633) is a
            // property of the load itself, so it is measured before any
            // scripted step runs (none of them fetch, but the read stays
            // exactly the first load). Skipped on the pages and widths the
            // WEIGHT config does not name, and opted out entirely by
            // `weight: null`, the way `motion` and `noJs` are.
            if (weight && page === weight.page && weight.viewportNames.includes(viewport.name)) {
              problems.push(...forEngine(firstLoadBudgetProblems(page, viewport, await handle.transferredBytes(), weight)));
            }
            // Read next: a broken scheme emulation invalidates every other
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
            // The carousels' keyboard activation (#621), before the pointer
            // carousel steps: the hero flow's walk must run before the ACMM
            // keyboard step's own walk passes the hero controls, and the
            // projects flow before the reach step's click-through moves the
            // track under it. Each step restarts the focus order from the top
            // of the page, so neither depends on where the Tab walk above
            // left focus.
            if (keyboard && page === carouselKeyboard.hero.page && carouselKeyboard.hero.viewportNames.includes(viewport.name)) {
              problems.push(...forEngine(carouselKeyboardProblems(page, viewport, await handle.carouselKeyboardFlow(carouselKeyboard.hero, keyboard), carouselKeyboard.hero, keyboard)));
            }
            if (keyboard && page === carouselKeyboard.projects.page && carouselKeyboard.projects.viewportNames.includes(viewport.name)) {
              problems.push(...forEngine(carouselKeyboardProblems(page, viewport, await handle.carouselKeyboardFlow(carouselKeyboard.projects, keyboard), carouselKeyboard.projects, keyboard)));
            }
            if (page === carousel.page && carousel.viewportNames.includes(viewport.name)) {
              let reach = await handle.carouselReach(carousel);
              let found = carouselProblems(page, viewport, reach);
              // A short reach that comes with none of the scrolls the page's
              // clicks requested is a measurement about the harness, not the
              // page (#578): re-measure once in a fresh context of the same
              // combination. A real #408 regression scrolls part-way, so it
              // fails both passes and stays reported; the transient engine
              // fault passes the second, which is then the measurement that
              // counts — the #518 probe-retry precedent: a transient fault
              // does not fail the gate, it is named. The re-measured problems
              // replace the first pass's either way, so a regression that
              // holds is reported once, from the confirming pass.
              if (found.length && engineWithheldScrolls(reach)) {
                console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: the track fired no scroll during the click-through — the engine withheld the page's scrolls (#578), re-measuring in a fresh context`);
                const redo = await driver.openPage(page, viewport, engine, scheme);
                try {
                  reach = await redo.carouselReach(carousel);
                  found = carouselProblems(page, viewport, reach);
                  if (!found.length) {
                    console.log(`::warning::[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: the carousel reach failed on a withheld-scrolls first pass and passed only after a re-measure in a fresh context — a transient engine fault, not a clean first-try pass (#578)`);
                  }
                } finally {
                  await redo.close();
                }
              }
              problems.push(...forEngine(found));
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
      // The first-load weight measurement (#633): every response this tab's
      // origin serves is collected so the front door's render can sum the
      // bytes a visitor's first load transfers. Collected on every tab (the
      // motion and no-JavaScript renders share openTab) but read only by the
      // weight step; the sibling project sites are excluded at read time the
      // way the runtime-error collector excludes them — their 404 is the
      // harness's, and their live weight is budgeted as the pinned allowance
      // instead (viewport-layout_weight.mjs).
      const responses = [];
      tab.on("response", (response) => responses.push(response));
      await tab.goto(`${origin}/${page}`, { waitUntil: "load" });
      await tab.evaluate(() => document.fonts.ready.then(() => true)); // fonts change text width
      return { context, tab, runtimeErrors, responses };
    };
    const driver = {
      async openPage(page, viewport, engine, scheme) {
        // The matrix contexts pin reducedMotion: "reduce" — the carousel
        // scrolls instantly (behavior "auto") and auto-advance is off, so the
        // layout matrix stays deterministic. The default-motion render
        // (#491) is the one context that opts out, through openMotionPage.
        const { context, tab, runtimeErrors, responses } = await openTab(page, viewport, engine, scheme, "reduce");
        return {
          async runtimeErrors() {
            return runtimeErrors();
          },
          // The front door's first-load weight (#633): sums the body bytes of
          // every same-origin response the render collected — the document,
          // the stylesheet, the font faces the engine's rendered text
          // actually uses, the eager images, the favicon if the engine
          // fetches one — with the sibling project sites excluded (their
          // local 404 is the harness's, not the page's; their live weight is
          // the budget's pinned allowance instead). The per-request list
          // rides the log, largest first, so a failing run — or a run that
          // wants to tighten the pin — names what was loaded without console
          // archaeology. A body the harness cannot re-read (none exists
          // today: the server never redirects and serves no streaming)
          // counts as zero bytes but still lands in the list, so the log
          // names it.
          async transferredBytes() {
            const requests = [];
            let bytes = 0;
            for (const response of responses) {
              const url = response.url();
              if (!url.startsWith(origin)) continue;
              const pathname = new URL(url).pathname;
              if (PROJECT_SITE_PREFIXES.some((prefix) => pathname.startsWith(prefix))) continue;
              let size = 0;
              try {
                size = (await response.body()).length;
              } catch {
                // Named in the request list at 0 bytes instead.
              }
              bytes += size;
              requests.push({ path: pathname, bytes: size });
            }
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: first load transferred ${bytes} bytes across ${requests.length} same-origin request(s)`);
            for (const request of requests.sort((a, b) => b.bytes - a.bytes)) {
              console.log(`  ${request.path} ${request.bytes} bytes`);
            }
            return { bytes, requests };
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
          // three) or stops moving, so short pages do not burn their press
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
          // The carousels' keyboard activation (#621): every scripted carousel
          // flow drives the controls with synthetic `.click()` calls, which
          // fire the handler whatever the element's focusability, and the
          // stub-DOM harnesses dispatch keydown events a stub cannot turn
          // into a click — so nothing anywhere proved a real keyboard
          // activates these controls. This step restarts the focus order from
          // the top of the page (the Tab-walk step above leaves focus eight
          // landings in, and the hero's dots precede its Next button, so a
          // walk started mid-controls could reach the button without ever
          // passing a Space-able dot), then Tab-walks bounded like the ACMM
          // step until focus lands on the carousel's Next button, presses
          // Enter, and reads whether the current slide actually advanced. It
          // then walks on to the config's Space target and presses Space with
          // the same assertion: a hero dot whose slide is not the current one
          // (activating the current slide's own dot cannot advance the
          // carousel, so the walk skips it), or — on projects, whose roving
          // dot tabindex keeps only the current dot reachable — the same Next
          // button focus already holds. Both slide reads happen immediately
          // after the press, before the projects script's 80ms scroll-sync
          // can revert a scroll a headless engine withheld (#578's shape):
          // the assertion is the activation itself — the handler's own
          // synchronous class/hidden toggle — not the scroll it requests.
          async carouselKeyboardFlow(config, keyboard) {
            const flow = { missing: [], slideCount: 0, enter: { reached: false, tabs: 0, focus: null, before: -1, after: -1 }, space: { reached: false, tabs: 0, focus: null, index: -1, before: -1, after: -1 } };
            flow.missing = await tab.evaluate((cfg) => [cfg.root, cfg.slide, cfg.next, cfg.spaceTarget].filter((selector) => !document.querySelector(selector)), config);
            if (flow.missing.length) return flow;
            const spaceOnNext = config.spaceTarget === config.next;
            await tab.evaluate(() => {
              if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
              window.__hiveWalkPrev = document.body;
            });
            const readCurrent = () =>
              tab.evaluate((cfg) => {
                const slides = Array.from(document.querySelector(cfg.root).querySelectorAll(cfg.slide));
                return slides.findIndex((slide) => (cfg.currentClass ? slide.classList.contains(cfg.currentClass) : !slide.hidden));
              }, config);
            for (let press = 1; press <= keyboard.carouselMaxTabs && !(flow.enter.reached && flow.space.reached); press++) {
              await tab.keyboard.press("Tab");
              const step = await tab.evaluate((cfg) => {
                const el = document.activeElement;
                const moved = el !== window.__hiveWalkPrev;
                window.__hiveWalkPrev = el;
                if (!el || el === document.body || !moved) return null;
                const slides = Array.from(document.querySelector(cfg.root).querySelectorAll(cfg.slide));
                const style = getComputedStyle(el);
                return {
                  onNext: el.matches(cfg.next),
                  dotIndex: Array.from(document.querySelectorAll(cfg.spaceTarget)).indexOf(el),
                  current: slides.findIndex((slide) => (cfg.currentClass ? slide.classList.contains(cfg.currentClass) : !slide.hidden)),
                  slideCount: slides.length,
                  label: el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : ""),
                  outlineWidth: style.outlineWidth,
                  outlineStyle: style.outlineStyle,
                  boxShadow: style.boxShadow,
                };
              }, config);
              if (!step) break;
              flow.slideCount = step.slideCount;
              if (!flow.enter.reached && step.onNext) {
                flow.enter.reached = true;
                flow.enter.tabs = press;
                flow.enter.focus = step;
                flow.enter.before = step.current;
                await tab.keyboard.press("Enter");
                flow.enter.after = await readCurrent();
                if (spaceOnNext && !flow.space.reached) {
                  flow.space.reached = true;
                  flow.space.tabs = press;
                  flow.space.focus = step;
                  flow.space.before = flow.enter.after;
                  await tab.keyboard.press("Space");
                  flow.space.after = await readCurrent();
                }
              } else if (!spaceOnNext && !flow.space.reached && step.dotIndex !== -1 && step.dotIndex !== step.current) {
                flow.space.reached = true;
                flow.space.tabs = press;
                flow.space.focus = step;
                flow.space.index = step.dotIndex;
                flow.space.before = step.current;
                await tab.keyboard.press("Space");
                flow.space.after = await readCurrent();
              }
            }
            const enterAdvanced = flow.enter.reached && flow.enter.before !== -1 && flow.enter.after === (flow.enter.before + 1) % flow.slideCount;
            const spaceAdvanced = spaceOnNext
              ? flow.space.reached && flow.space.before !== -1 && flow.space.after === (flow.space.before + 1) % flow.slideCount
              : flow.space.reached && flow.space.after === flow.space.index;
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: carousel keyboard Next ${flow.enter.reached ? `reached by Tab after ${flow.enter.tabs} press(es), Enter ${enterAdvanced ? "advanced the slide" : `left the carousel on slide ${flow.enter.after + 1}`}` : `not reachable within ${keyboard.carouselMaxTabs} Tab presses`}, Space ${flow.space.reached ? `on ${spaceOnNext ? "the Next button" : `the dot for slide ${flow.space.index + 1}`} ${spaceAdvanced ? "activated it" : "did not activate it"}` : "target not reachable"}`);
            return flow;
          },
          async carouselReach(carousel) {
            const reach = await tab.evaluate(async (car) => {
              const root = document.querySelector(car.root);
              const track = root.querySelector(car.track);
              const slides = Array.from(root.querySelectorAll(car.slide));
              const maxScrollLeft = track.scrollWidth - track.clientWidth;
              const reach = { scrollable: maxScrollLeft > 1, slideCount: slides.length, current: -1, scrollLeft: track.scrollLeft, maxScrollLeft, scrolls: 0 };
              if (!reach.scrollable) return reach;
              // The evidence the #581 false report lacked: the slide and scroll
              // position this same context's earlier steps left the carousel
              // on, read before this step touches anything. The Tab walk can
              // focus a card (the page script's focusin handler goTo()s it
              // into view), and a late scroll-sync or IntersectionObserver
              // callback can move `current` after it, so a short reach is only
              // meaningful relative to where the count started.
              reach.startCurrent = slides.findIndex((slide) => slide.classList.contains(car.currentClass));
              reach.startScrollLeft = track.scrollLeft;
              // Start the count from the first slide (#581): click the first
              // dot — the page script builds one button per slide, in slide
              // order, and a click goTo()s that slide — and settle, so the
              // click-through's slides.length - 1 Next clicks end on the last
              // slide wherever the carousel began. goTo() wraps modulo
              // slides.length, so counting on from a mid-track slide ends
              // short of the last by exactly that offset with no page
              // regression at all. Best effort: with no dots to click (the
              // page script never booted) no slide carries the current class
              // either, and the count below reports current -1.
              const firstDot = document.querySelector(`${car.dots} button`);
              if (firstDot) {
                firstDot.click();
                await new Promise((settled) => setTimeout(settled, car.settleMs));
              }
              reach.resetCurrent = slides.findIndex((slide) => slide.classList.contains(car.currentClass));
              reach.resetScrollLeft = track.scrollLeft;
              // The signal engineWithheldScrolls reads (#578): every scroll
              // event the track fires during the click-through — the listener
              // attaches after the reset so the reset's own scroll does not
              // count — so a report can tell a page that scrolled but fell
              // short (the #408 shape) from an engine that performed none of
              // the scrolls the page's clicks requested.
              track.addEventListener("scroll", () => { reach.scrolls++; }, { passive: true });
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
            // The start/reset evidence rides the log line, so the next false
            // report of this shape (#581) carries where the count began
            // without console archaeology.
            const began = reach.startCurrent === undefined
              ? ""
              : `, the count starting from slide ${reach.resetCurrent + 1} at ${reach.resetScrollLeft}px (this context had left the carousel on slide ${reach.startCurrent + 1} at ${reach.startScrollLeft}px)`;
            console.log(`[${engine.name}] ${page} at ${viewport.width}px in the ${scheme} color scheme: carousel current slide ${reach.current + 1}/${reach.slideCount}, scrolled ${reach.scrollLeft}/${reach.maxScrollLeft}px, ${reach.scrolls} scroll(s) fired${began}`);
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

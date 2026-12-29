// Part of the rendered-viewport layout gate (entry: scripts/viewport-layout.mjs,
// which re-exports every name here — split #553): the carousel steps — the
// projects carousel reaching its last slides (#408), the default-motion
// render (#491) and the carousels' keyboard activation (#621) — their
// configs, and the pure decision functions that read what the browser
// reports about them. MOTION mirrors the hero carousel's selectors too, so
// HERO (and KEYBOARD, whose carouselMaxTabs bounds the keyboard step's walk)
// are imported from viewport-layout_hero.mjs, where the hero step and its
// config live. scripts/viewport-layout.test.mjs drives everything here
// through the entry's re-exports; zero dependencies.
import { HERO, KEYBOARD, focusIndicated } from "./viewport-layout_hero.mjs";

// The projects carousel is asserted only on the page and at the widths where
// #408 shipped: the widths at which its track actually scrolls. #517 graduated
// the family catalog to projects/index.html and the carousel moved with it, so
// the reach assertions follow the page it renders on. The selectors are the
// ones the inline script queries (page-markup.test.mjs pins them to the
// markup, so a renamed attribute fails the fast suite before this gate runs).
// `dots` names the wrap the page's inline script fills with one button per
// slide, in slide order; the reach step clicks its first button to start the
// count from the first slide (#581), so the #408 arithmetic cannot inherit
// whatever the context's earlier steps left behind.
export const CAROUSEL = {
  page: "projects/index.html",
  viewportNames: ["tablet", "desktop"],
  root: "[data-carousel]",
  track: "[data-car-track]",
  slide: "[data-slide]",
  next: "[data-car-next]",
  dots: "[data-car-dots]",
  currentClass: "is-current",
  settleMs: 250,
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

// The carousels' keyboard activation (#621): every scripted carousel flow
// above drives the controls with synthetic `.click()` calls inside
// `tab.evaluate` — which fire the click handler whether or not the element is
// keyboard-focusable or keyboard-activatable — and the stub-DOM harness
// (scripts/carousels.test.mjs) dispatches synthetic keydown events a stub DOM
// cannot turn into a click, so no check anywhere proved a real keyboard
// activates these controls: a control that stops being a focusable
// `<button>`, or a handler that moves to pointer-only events, merged green
// while keyboard users could no longer operate the site's most prominent
// interactive components (WCAG 2.1.1, which the site's accessibility
// statement targets). The keyboard step Tab-walks from the top of the page to
// the carousel's Next button and presses Enter, then reaches the Space
// target and presses Space, asserting each press actually advanced the
// carousel. The two carousels need different Space targets:
//   - the hero's script sets no tabIndex on its dots, so every dot stays in
//     tab order and the walk can reach a dot whose slide is not current —
//     Space on it must take the carousel to that dot's slide;
//   - the projects dots carry a roving tabindex (`d.tabIndex = on ? 0 : -1`,
//     the same pattern the ACMM tablist uses), so the only dot a walk can
//     ever reach is the current slide's own and activating it cannot advance
//     the carousel — Space is pressed on the Next button instead, the control
//     the reach step already clicks with a pointer.
// The selectors mirror HERO and CAROUSEL so the step queries what the
// reduce-motion matrix already pins (the live-tree tests hold them equal).
// `currentClass` marks how each carousel names its current slide: the
// projects script toggles CAROUSEL.currentClass on it, while the hero toggles
// the `hidden` attribute on every other slide, so the hero config carries no
// currentClass and the step reads the slide that is not hidden. The projects
// flow is scoped to CAROUSEL's viewportNames — the widths its track scrolls —
// because the script's scroll-sync reverts `current` on a track that cannot
// scroll; the hero flow mirrors HERO's bracketing widths (its slides toggle
// `hidden`, which no scroll sync can revert).
export const CAROUSEL_KEYBOARD = {
  hero: {
    page: HERO.page,
    viewportNames: HERO.viewportNames,
    root: HERO.root,
    slide: HERO.slide,
    next: "[data-hero-next]",
    spaceTarget: "[data-hero-dots] button",
  },
  projects: {
    page: CAROUSEL.page,
    viewportNames: CAROUSEL.viewportNames,
    root: CAROUSEL.root,
    slide: CAROUSEL.slide,
    next: CAROUSEL.next,
    spaceTarget: CAROUSEL.next,
    currentClass: CAROUSEL.currentClass,
  },
};

// One problem per way the carousel can fail to reach its last slides. A track
// that does not scroll (narrow viewports lay the slides out whole) has nothing
// to reach, so it is not asserted. `reach` is what the browser reports after
// clicking Next through every slide:
//   { scrollable, slideCount, current, scrollLeft, maxScrollLeft, scrolls,
//     startCurrent, startScrollLeft, resetCurrent, resetScrollLeft }
// where `scrolls` counts the track's scroll events during the click-through —
// the signal engineWithheldScrolls reads — and the start/reset fields carry
// where the context left the carousel and where the step's first-dot reset
// then put it (#581). They are absent from reports that measure no
// click-through from the first slide (the default-motion step's reach); a
// count that verifiably began past the first slide is named in the problem,
// so a red log says the #408 arithmetic itself is in doubt.
export function carouselProblems(page, viewport, reach) {
  if (!reach.scrollable) return [];
  const problems = [];
  const last = reach.slideCount - 1;
  if (reach.current !== last) {
    // A count that began past the first slide says so (#581): the first-dot
    // reset did not take, so the short reach may measure the harness rather
    // than the page — the assertion stands either way, unsoftened.
    const beganOffFirst = Number.isInteger(reach.resetCurrent) && reach.resetCurrent > 0
      ? ` — the count began on slide ${reach.resetCurrent + 1}, not the first, so the reset to the first slide did not take (#581)`
      : "";
    problems.push(
      `${page} at a ${viewport.width}px viewport: after clicking Next through every slide the current slide is ${reach.current}, never the last (${last}) — the carousel cannot reach its last slides (the #408 shape)${beganOffFirst}`,
    );
  }
  if (reach.scrollLeft < reach.maxScrollLeft - 1) {
    problems.push(
      `${page} at a ${viewport.width}px viewport: the carousel track stopped at ${reach.scrollLeft}px of its ${reach.maxScrollLeft}px maximum scroll — the last slides are never shown (the #408 shape)`,
    );
  }
  return problems;
}

// Whether a reach report shows the engine performing none of the scrolls the
// page's clicks requested (#578): the click handlers demonstrably ran (a throw
// would have failed the step, and the runtime-error collector stays empty),
// yet the track fired no scroll event at all, so the position the report reads
// is the one the preceding steps left and the short reach it reports is the
// harness, not the page. Headless WebKit does this intermittently — twice in
// the gate's history it dropped every one of the eleven programmatic
// `track.scrollTo` calls a click-through made, in one cell only (1280px, dark
// scheme), while the same engine at the same width passed in the other scheme
// seconds later and Chromium and Firefox passed everywhere; a real #408
// regression scrolls part-way (the original scrolled to the cap and stuck
// mid-track), so its report carries scrolls. This is the same measurement
// class that keeps Firefox out of MOTION.projectsEngines — "a reach or pause
// measurement would report the harness, not the page" — but transient rather
// than per-engine, so the caller re-measures instead of skipping. A report
// without a `scrolls` count (the default-motion step's reach, whose scroll
// events the smooth-scroll path fires differently) is never flagged.
export function engineWithheldScrolls(reach) {
  return reach.scrollable && reach.scrolls === 0;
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

// One problem per way a carousel's keyboard activation can fail in a real
// browser (#621). `flow` is what the browser reports after Tab-walking from
// the top of the page and pressing real keys on the carousel's controls:
//   { missing, slideCount,
//     enter: { reached, tabs, focus, before, after },
//     space: { reached, tabs, focus, index, before, after } }
// where `enter.reached` means a real Tab walk landed focus on the carousel's
// Next button (which alone proves the controls are keyboard-focusable — a
// synthetic `.click()` fires the handler whatever the element is), `enter`
// carries the slide index before and after Enter was pressed on it, and
// `space` the same for the Space target the config names — a hero dot (whose
// `index` is the slide it must select) or, on projects, the Next button
// again. A script that never booted is named as the #451 shape (the hero
// keeps its controls hidden without it, so the walk reports the reachability
// break first); every other break is the #621 shape: the key press reached a
// real focused button and the carousel still did not advance.
export function carouselKeyboardProblems(page, viewport, flow, config = CAROUSEL_KEYBOARD.hero, keyboard = KEYBOARD) {
  const where = `${page} at a ${viewport.width}px viewport`;
  const spaceOnNext = config.spaceTarget === config.next;
  const spaceLabel = spaceOnNext ? "the carousel's Next button" : "a slide dot";
  const problems = [];
  if (flow.missing?.length) {
    problems.push(`${where}: the markup no longer carries ${flow.missing.join(", ")} — the carousel keyboard step cannot run`);
    return problems;
  }
  const enter = flow.enter ?? {};
  if (!enter.reached) {
    problems.push(`${where}: Tab never reaches the carousel's Next button within ${keyboard.carouselMaxTabs} presses — the carousel controls are not keyboard-reachable (the #621 shape)`);
    return problems;
  }
  if (!focusIndicated(enter.focus)) {
    problems.push(`${where}: ${enter.focus?.label} shows no visible focus indication when keyboard-focused (outline ${JSON.stringify(enter.focus?.outlineWidth)} ${JSON.stringify(enter.focus?.outlineStyle)}, no box-shadow) — the focus styles are broken (the #506 shape)`);
  }
  if (enter.before === -1) {
    problems.push(`${where}: the carousel marks no slide current before Enter — its script never booted (the #451 shape)`);
  } else if (enter.after !== (enter.before + 1) % flow.slideCount) {
    problems.push(`${where}: Enter on the carousel's Next button leaves the carousel on slide ${enter.after + 1} of ${flow.slideCount}, not the next slide — the button is not keyboard-activatable (the #621 shape)`);
  }
  const space = flow.space ?? {};
  if (!space.reached) {
    problems.push(`${where}: Tab never reaches ${spaceLabel} within ${keyboard.carouselMaxTabs} presses — the carousel's Space activation cannot be measured (the #621 shape)`);
    return problems;
  }
  if (!focusIndicated(space.focus)) {
    problems.push(`${where}: ${space.focus?.label} shows no visible focus indication when keyboard-focused (outline ${JSON.stringify(space.focus?.outlineWidth)} ${JSON.stringify(space.focus?.outlineStyle)}, no box-shadow) — the focus styles are broken (the #506 shape)`);
  }
  if (spaceOnNext) {
    if (space.before === -1) {
      problems.push(`${where}: the carousel marks no slide current before Space — its script never booted (the #451 shape)`);
    } else if (space.after !== (space.before + 1) % flow.slideCount) {
      problems.push(`${where}: Space on the carousel's Next button leaves the carousel on slide ${space.after + 1} of ${flow.slideCount}, not the next slide — Space does not activate the button (the #621 shape)`);
    }
  } else if (space.after !== space.index) {
    problems.push(`${where}: Space on the dot for slide ${space.index + 1} leaves the carousel on slide ${space.after + 1} of ${flow.slideCount}, not that dot's slide — the dot is not keyboard-activatable (the #621 shape)`);
  }
  return problems;
}

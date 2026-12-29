// Part of the rendered-viewport layout gate (entry: scripts/viewport-layout.mjs,
// which re-exports every name here — split #553): the page-step configs — the
// hero carousel, the Share-your-story dialog, the ACMM maturity-ladder
// tablist and the no-JavaScript fallback render (#489) — and the pure
// decision functions that read what the browser reports about them. NO_JS
// mirrors HERO, STORY_DIALOG and ACMM, so those configs live here with it.
// scripts/viewport-layout.test.mjs drives everything here through the entry's
// re-exports, against fake flows; zero dependencies.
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
  classPages: ["index.html", "projects/index.html", "integrations/index.html", "stories/index.html", "accessibility/index.html", "news/index.html"],
  heroPage: HERO.page,
  heroSlide: HERO.slide,
  heroControls: ".hero-controls",
  storyPage: STORY_DIALOG.page,
  storyOpen: STORY_DIALOG.open,
  levelsPage: ACMM.page,
  levelPanel: ACMM.panel,
};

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
//     panel — the tablist operated end-to-end without a pointer;
//   - the carousel flow (viewport-layout_carousel.mjs's CAROUSEL_KEYBOARD,
//     #621) reuses the two carousels' selectors — `carouselMaxTabs` bounds the
//     Tab presses it takes to walk from the top of the page to the hero's Next
//     button, the furthest control either step targets (index.html carries
//     roughly thirty-five focusables ahead of it, script-built dots included),
//     then Enter and Space must each advance the carousel.
export const KEYBOARD = {
  walkMaxTabs: 8,
  acmmMaxTabs: 60,
  carouselMaxTabs: 48,
};

// Whether a keyboard-focused control's computed style shows a visible focus
// indication (#506): a non-none outline with a positive width (the
// `:focus-visible` rules paint `2px solid`, and the UA's default ring reports
// `1px auto`), or a box-shadow (the carousel dots and ACMM cards replace the
// outline with one). The same computed-style technique the scheme marker uses
// for `--bg`, applied to the focus cascade no stub DOM can render.
// Exported for viewport-layout_carousel.mjs's carousel keyboard step (#621),
// which asserts the same indication on the carousel controls its walk reaches.
export function focusIndicated(landing) {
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

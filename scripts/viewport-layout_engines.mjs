// Part of the rendered-viewport layout gate (entry: scripts/viewport-layout.mjs,
// which re-exports every name here — split #553): the render matrix — which
// pages, viewports, browser engines and color schemes the gate renders, the
// harness-scoped console noise and off-site prefixes those renders must
// ignore, and the pure decision functions that read what the browser reports
// about a render (horizontal overflow, the scheme marker, runtime errors).
// scripts/viewport-layout.test.mjs drives everything here through the entry's
// re-exports, against fixture stylesheets and fake tabs; zero dependencies.
// The content pages the gate renders: the site's self-styled pages. index.html,
// the projects/ and integrations/ catalog pages (#517), stories/index.html and news/index.html
// carry the site stylesheet and nav; 404.html carries
// its own inline <style> (page-404.test.mjs pins it as neither a redirect
// shortcut nor a stylesheet-sharer), and GitHub Pages serves it for every
// unknown path — the availability probe watches it on the live site too — so
// a CSS edit there could ship a layout regression with every other gate
// green. Every other committed page is a redirect shortcut or shares these
// pages' stylesheet and nav — an invariant viewport-layout.test.mjs enforces
// against the tree (#459): every committed non-redirect page must be listed
// here, so a new content page fails the fast suite until it joins this list.
export const PAGES = ["index.html", "projects/index.html", "integrations/index.html", "stories/index.html", "accessibility/index.html", "news/index.html", "404.html", "agenda/index.html", "agenda/2026-12-03/index.html", "agenda/2026-11-19/index.html", "agenda/2026-11-05/index.html", "agenda/2026-10-22/index.html", "agenda/2026-10-08/index.html", "agenda/2026-09-24/index.html", "agenda/2026-09-10/index.html"];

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
  pages: ["index.html", "projects/index.html", "integrations/index.html", "stories/index.html", "accessibility/index.html", "news/index.html", "agenda/index.html", "agenda/2026-12-03/index.html", "agenda/2026-11-19/index.html", "agenda/2026-11-05/index.html", "agenda/2026-10-22/index.html", "agenda/2026-10-08/index.html", "agenda/2026-09-24/index.html", "agenda/2026-09-10/index.html"],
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

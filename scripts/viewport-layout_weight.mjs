// Part of the rendered-viewport layout gate (entry: scripts/viewport-layout.mjs,
// which re-exports every name here — split #553): the front door's first-load
// weight budget (#633). Delivered performance was the one visitor-experience
// axis with no commitment and no gate: accessibility, rendered layout across
// three engines, link and content integrity, availability and deploy
// freshness are all committed to and enforced, but nothing measured what the
// front door costs a visitor to load — and since the analytics decision
// (#480, recorded by merged PR #483) keeps the site at zero visitor tracking
// and GitHub Pages provides no request logs, no real-user signal can ever
// arrive: a synthetic check is the only possible one. The observed condition
// that motivates the budget: the front door's dominant first-load cost is
// the software-factory iframe its opening section embeds — a ~230KB document
// served by a sibling Pages repo whose documented deploy path is a
// copy-and-push with no pull request and no checks — so the front door's
// weight could grow on the live domain while every check here stayed green,
// the same silent-drift class the adopter, version-pin and sibling
// deploy-freshness gates already cover. Weight incidents have happened
// before (#110 committed a 336,799-byte logo.png).
// The budget therefore has two halves, both pinned in this module:
//   - the bytes this repository serves for the front door's first load are
//     measured hermetically by the viewport gate — the same-origin responses
//     its real-browser render of index.html transfers, with the sibling
//     project sites excluded the way the runtime-error collector excludes
//     them (their local 404 is a property of the hermetic harness, not of
//     the page) — and must fit the budget minus the sibling allowance;
//   - the sibling iframe document's live size is bounded by the allowance
//     itself, asserted against the live origin by the 6-hourly availability
//     probe in .github/workflows/links.yml (which already fetches the
//     document), because no pull request in this repository can review that
//     repo's pushes — the probe is where the sibling's growth fails a check
//     the moment it happens.
// The two constants are the commitment: raising either is a deliberate edit
// a reviewer sees, not silent drift. An LCP bound is deliberately not
// asserted: rendered timing in headless CI is engine- and runner-noise
// shaped and would flap, while transferred bytes are exactly the cost a
// visitor pays for the first load and are deterministic per pinned browser
// version. The availability job derives its copy of the sibling allowance
// from this file (the same one-definition rule as SOFT_404_RE from
// check-links.sh), so the workflow and the gate cannot drift apart.
// scripts/viewport-layout.test.mjs drives the decision function against
// fixtures; zero dependencies.
// The total the front door commits to for a visitor's first load. Measured
// 2026-12-29: this site's own first-load resources sum to at most 642,875
// bytes (the eager same-origin assets: index.html, style.css, every
// self-hosted font face, the favicon, the honeycomb background and the
// adopter logos — the static worst case, since a browser fetches only the
// font faces its rendered text uses and may skip the favicon), and the
// sibling iframe document measured 229,911 bytes; 1,000,000 leaves headroom
// over that worst case while still failing a single oversized asset (the
// #110 shape) the moment it merges. Tighten it with the per-engine totals
// the gate logs; raise it only deliberately.
export const FIRST_LOAD_BUDGET_BYTES = 1000000;

// The part of the budget reserved for the software-factory document the
// homepage's opening section embeds — the front door's dominant single cost,
// served by the sibling hivecommons/software-factory Pages repo. Measured
// 229,911 bytes on 2026-12-29; 250,000 is the ceiling the 6-hourly
// availability probe asserts against the live document.
export const SIBLING_IFRAME_BUDGET_BYTES = 250000;

// Where the weight step runs: the front door, at the desktop width only.
// First-load requests are width-independent (no srcset, no art direction;
// the lazy images' fetch window depends on the constant viewport height),
// so one width is enough — the MOTION precedent — and measuring in every
// engine and color scheme, riding renders the matrix opens anyway, costs
// nothing extra while covering an engine that fetches more font faces or
// the favicon than another.
export const WEIGHT = {
  page: "index.html",
  viewportNames: ["desktop"],
  budgetBytes: FIRST_LOAD_BUDGET_BYTES,
  siblingBudgetBytes: SIBLING_IFRAME_BUDGET_BYTES,
};

// One problem when the front door's measured first-load bytes, plus the
// allowance pinned for the sibling-served iframe the page embeds, exceed the
// budget; none when they fit — the ceiling is inclusive, so the measured
// bytes may equal the budget minus the allowance exactly. `measurement` is
// what the driver collected for the render ({ bytes, requests }); only
// `bytes` decides, `requests` rides the driver's log so a failing run names
// what was loaded.
export function firstLoadBudgetProblems(page, viewport, measurement, weight = WEIGHT) {
  const where = `${page} at a ${viewport.width}px viewport`;
  const bytes = measurement?.bytes;
  if (!Number.isFinite(bytes) || bytes < 0) {
    return [`${where}: the first-load weight step read ${JSON.stringify(bytes)} bytes, not a byte count it can compare against the budget`];
  }
  if (bytes + weight.siblingBudgetBytes > weight.budgetBytes) {
    return [
      `${where}: the front door's first load transferred ${bytes} bytes of this site's own resources, which with the ${weight.siblingBudgetBytes}-byte allowance for the sibling-served software-factory iframe exceeds the ${weight.budgetBytes}-byte first-load budget pinned in scripts/viewport-layout_weight.mjs (#633) — a heavier asset merged, or the budget must be raised deliberately`,
    ];
  }
  return [];
}

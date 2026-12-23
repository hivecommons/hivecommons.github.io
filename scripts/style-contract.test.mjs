#!/usr/bin/env node
// Static gate for the site's CSS and its contract with the pages' markup and
// inline scripts. The stub-DOM tests prove a script toggles `is-active`; the
// markup gate proves the data-* hooks exist. Neither notices when style.css
// drifts: a stray brace that drops every rule after it, a `var(--x)` whose
// custom property nobody defines (the declaration is then invalid at
// computed-value time and the browser silently uses the initial value), a
// state class the script toggles that no rule styles any more, a
// `--hero-h` the script measures that CSS stopped reading, or a url() whose
// font or image file was renamed, truncated or never committed (the browser
// just keeps the fallback font). This file checks those contracts. Zero
// dependencies.
// Usage: node --test scripts/style-contract.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { htmlFiles, isRedirectPage, lineOf } from "./html-pages.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

// Replace every non-newline character so line numbers survive.
function blank(s) {
  return s.replace(/[^\n]/g, " ");
}

function markupOnly(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, blank).replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, blank);
}

// Bodies of the page's runnable inline scripts (not JSON-LD, not external).
export function inlineScripts(html) {
  const out = [];
  for (const m of html.matchAll(/<script\b(?![^>]*\bsrc=)(?![^>]*\btype\s*=\s*["'](?!module|text\/javascript)[^"']*["'])[^>]*>([\s\S]*?)<\/script>/gi)) out.push(m[1]);
  return out;
}

export function inlineStyles(html) {
  return [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => ({ css: m[1], line: lineOf(html, m.index) }));
}

// Local stylesheet hrefs a page links (absolute-from-site-root or relative).
export function localStylesheetHrefs(html) {
  const out = [];
  for (const m of markupOnly(html).matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?stylesheet\b/i.test(tag)) continue;
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
    const value = href && (href[1] ?? href[2] ?? href[3]);
    if (value && !/^(?:[a-z]+:)?\/\//i.test(value)) out.push(value.split(/[?#]/)[0]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// CSS structure: comments and strings terminate, braces and parens balance,
// every declaration in a style block is `name: value`, and nothing but
// at-statements sits at the top level. Returns human-readable problems.
// ---------------------------------------------------------------------------

export function stripComments(css) {
  let out = "";
  let i = 0;
  while (i < css.length) {
    if (css.startsWith("/*", i)) {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) { out += blank(css.slice(i)); break; }
      out += blank(css.slice(i, end + 2));
      i = end + 2;
    } else {
      out += css[i++];
    }
  }
  return out;
}

function splitDeclarations(text) {
  const chunks = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === ";" && depth <= 0) { chunks.push(cur); cur = ""; }
    else cur += ch;
  }
  chunks.push(cur);
  return chunks;
}

export function cssStructureProblems(css, label = "css") {
  const problems = [];
  let i = 0;
  let line = 1;
  let paren = 0;
  // Each frame collects the text of its own block with nested blocks removed.
  const stack = [{ prelude: null, line: 1, text: "" }];
  const top = () => stack[stack.length - 1];

  const checkDeclarations = (frame) => {
    for (const raw of splitDeclarations(frame.text)) {
      const chunk = raw.trim();
      if (chunk === "") continue;
      if (frame.prelude === null) {
        if (!chunk.startsWith("@")) problems.push(`${label} line ${frame.line}: top-level text "${chunk.slice(0, 40)}" is not a rule or at-statement`);
      } else if (!/^(?:--[\w-]*|[-\w]+)\s*:\s*\S/.test(chunk)) {
        problems.push(`${label} line ${frame.line}: malformed declaration "${chunk.slice(0, 40)}" in "${frame.prelude}"`);
      }
    }
  };

  while (i < css.length) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) { problems.push(`${label} line ${line}: unterminated comment`); break; }
      line += (css.slice(i, end + 2).match(/\n/g) || []).length;
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== ch && css[j] !== "\n") j += css[j] === "\\" ? 2 : 1;
      if (css[j] !== ch) { problems.push(`${label} line ${line}: unterminated string`); return problems; }
      // Keep the quotes but blank the content so a ";" or "{" in a string is inert.
      top().text += ch + " ".repeat(Math.max(0, j - i - 1)) + ch;
      i = j + 1;
      continue;
    }
    if (ch === "\n") line++;
    if (ch === "(") paren++;
    else if (ch === ")") {
      paren--;
      if (paren < 0) { problems.push(`${label} line ${line}: unexpected ")"`); paren = 0; }
    } else if (ch === "{" && paren === 0) {
      const frame = top();
      const cut = frame.text.lastIndexOf(";") + 1;
      const prelude = frame.text.slice(cut).trim();
      frame.text = frame.text.slice(0, cut);
      if (prelude === "") problems.push(`${label} line ${line}: "{" without a selector or at-rule prelude`);
      stack.push({ prelude: prelude || "?", line, text: "" });
      i++;
      continue;
    } else if (ch === "}" && paren === 0) {
      if (stack.length === 1) { problems.push(`${label} line ${line}: unexpected "}"`); i++; continue; }
      checkDeclarations(stack.pop());
      i++;
      continue;
    }
    top().text += ch;
    i++;
  }
  if (paren > 0) problems.push(`${label}: ${paren} unclosed "("`);
  while (stack.length > 1) {
    const frame = stack.pop();
    problems.push(`${label} line ${frame.line}: unclosed "{" for "${frame.prelude}"`);
  }
  checkDeclarations(stack[0]);
  return problems;
}

// ---------------------------------------------------------------------------
// Contracts between CSS, markup and inline scripts.
// ---------------------------------------------------------------------------

// Custom properties a stylesheet or inline <style> declares.
export function cssCustomPropertyDefinitions(css) {
  return new Set([...stripComments(css).matchAll(/(?:^|[{;\s])(--[\w-]+)\s*:/g)].map((m) => m[1]));
}

// Custom properties a page defines outside the stylesheet: style="--i:1" on
// an element, or script.style.setProperty('--hero-h', …).
export function pageCustomPropertyDefinitions(html) {
  const out = new Set();
  for (const m of markupOnly(html).matchAll(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    for (const d of (m[1] ?? m[2]).matchAll(/(?:^|[;\s])(--[\w-]+)\s*:/g)) out.add(d[1]);
  }
  for (const d of scriptSetProperties(html)) out.add(d);
  return out;
}

export function scriptSetProperties(html) {
  const out = new Set();
  for (const src of inlineScripts(html)) {
    for (const m of src.matchAll(/\.setProperty\(\s*["'](--[\w-]+)["']/g)) out.add(m[1]);
  }
  return [...out].sort();
}

// var(--x) uses that carry no fallback value, with their line numbers.
export function cssVarUsesWithoutFallback(css) {
  const clean = stripComments(css);
  return [...clean.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => ({ name: m[1], line: lineOf(clean, m.index) }));
}

export function undefinedCustomProperties(css, definitions, label = "css") {
  const defs = new Set(definitions);
  const seen = new Set();
  const problems = [];
  for (const { name, line } of cssVarUsesWithoutFallback(css)) {
    if (defs.has(name) || seen.has(name)) continue;
    seen.add(name);
    problems.push(`${label} line ${line}: var(${name}) has no fallback and ${name} is defined nowhere (stylesheet, inline style= or script setProperty)`);
  }
  return problems;
}

export function cssVarNamesConsumed(css) {
  return new Set([...stripComments(css).matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]));
}

export function unconsumedScriptProperties(html, css, label) {
  const consumed = cssVarNamesConsumed(css);
  return scriptSetProperties(html)
    .filter((name) => !consumed.has(name))
    .map((name) => `${label}: script sets ${name} via setProperty but no var(${name}) reads it in CSS`);
}

// Class selectors a stylesheet names (after dropping strings and url()).
export function cssClassSelectors(css) {
  const clean = stripComments(css).replace(/url\([^)]*\)/g, "url()").replace(/"[^"]*"|'[^']*'/g, '""');
  return new Set([...clean.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]));
}

function stringLiterals(args) {
  return [...args.matchAll(/["']([^"']*)["']/g)].map((m) => m[1]);
}

// Classes the page's inline scripts write via classList.add/remove/toggle/replace.
export function scriptToggledClasses(html) {
  const out = new Set();
  for (const src of inlineScripts(html)) {
    for (const m of src.matchAll(/classList\s*\.\s*(add|remove|toggle|replace)\s*\(([^)]*)\)/g)) {
      const lits = stringLiterals(m[2]);
      // toggle(name, force): only the first argument is a class name.
      for (const c of m[1] === "toggle" ? lits.slice(0, 1) : lits) if (/^-?[_a-zA-Z][\w-]*$/.test(c)) out.add(c);
    }
  }
  return [...out].sort();
}

// Classes an inline script only reads back (contains / selector strings), which
// make a JS-only state class legitimate even when no CSS rule styles it.
export function scriptObservedClasses(html) {
  const out = new Set();
  for (const src of inlineScripts(html)) {
    for (const m of src.matchAll(/classList\s*\.\s*contains\s*\(\s*["']([^"']+)["']/g)) out.add(m[1]);
    for (const m of src.matchAll(/(?:querySelector(?:All)?|closest|matches)\s*\(\s*["']([^"']*)["']/g)) {
      for (const c of m[1].matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) out.add(c[1]);
    }
  }
  return out;
}

export function unstyledScriptClasses(html, css, label) {
  const styled = cssClassSelectors(css);
  for (const s of inlineStyles(html)) for (const c of cssClassSelectors(s.css)) styled.add(c);
  const observed = scriptObservedClasses(html);
  return scriptToggledClasses(html)
    .filter((c) => !styled.has(c) && !observed.has(c))
    .map((c) => `${label}: inline script toggles class "${c}" but no CSS rule or script selector references .${c}`);
}

// data-* attribute selectors the stylesheet uses must exist in some page.
export function cssDataSelectors(css) {
  return [...new Set([...stripComments(css).matchAll(/\[(data-[\w-]+)/g)].map((m) => m[1]))].sort();
}

export function missingCssDataSelectors(css, markups, label = "css") {
  return cssDataSelectors(css)
    .filter((attr) => !markups.some((markup) => new RegExp(`\\s${attr}(?=[\\s=/>])`).test(markup)))
    .map((attr) => `${label}: selector [${attr}] matches no element in any committed page`);
}

// ---------------------------------------------------------------------------
// Asset references. A url() that names a missing file fails silently in the
// browser: a @font-face with font-display: swap just keeps the fallback font
// and a background-image is simply absent, with nothing in CI to notice. The
// link checker only reads href/src in HTML, so these checks resolve every
// local url() in the stylesheet and inline <style> blocks against the
// checkout and confirm the file's magic bytes agree with its format() hint
// (or extension), so a renamed, truncated or mis-typed asset cannot ship.
// ---------------------------------------------------------------------------

// Local url() references with their line, optional format() hint and the
// property they appear in. data:, fragment and external (scheme or //) URLs
// are skipped; query/hash suffixes are dropped.
export function cssUrlReferences(css) {
  const clean = stripComments(css);
  const out = [];
  const re = /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)(?:\s*format\(\s*["']([^"']+)["']\s*\))?/g;
  for (const m of clean.matchAll(re)) {
    const raw = (m[1] ?? m[2] ?? m[3]).trim();
    if (raw === "" || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(raw)) continue;
    out.push({ url: raw.split(/[?#]/)[0], line: lineOf(clean, m.index), format: m[4] ? m[4].toLowerCase() : null });
  }
  return out;
}

// Resolve a url() against the site root (leading /) or the referencing file's directory.
export function resolveAssetPath(url, fromFile) {
  return url.startsWith("/") ? join(ROOT, url) : resolve(dirname(fromFile), url);
}

const SIGNATURES = {
  woff2: [Buffer.from("wOF2")],
  woff: [Buffer.from("wOFF")],
  truetype: [Buffer.from([0x00, 0x01, 0x00, 0x00]), Buffer.from("true")],
  opentype: [Buffer.from("OTTO"), Buffer.from([0x00, 0x01, 0x00, 0x00])],
  png: [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  jpg: [Buffer.from([0xff, 0xd8, 0xff])],
  gif: [Buffer.from("GIF87a"), Buffer.from("GIF89a")],
  webp: [Buffer.from("RIFF")],
  ico: [Buffer.from([0x00, 0x00, 0x01, 0x00])],
};
const EXT_KIND = { woff2: "woff2", woff: "woff", ttf: "truetype", otf: "opentype", png: "png", jpg: "jpg", jpeg: "jpg", gif: "gif", webp: "webp", ico: "ico", svg: "svg" };
const FORMAT_KIND = { woff2: "woff2", woff: "woff", truetype: "truetype", opentype: "opentype", "truetype-variations": "truetype", "opentype-variations": "opentype", "woff2-variations": "woff2", "woff-variations": "woff" };

// The kind a reference claims to be: the format() hint wins over the extension.
export function expectedAssetKind(url, format) {
  if (format && FORMAT_KIND[format]) return FORMAT_KIND[format];
  const ext = /\.([a-z0-9]+)$/i.exec(url);
  return ext ? EXT_KIND[ext[1].toLowerCase()] ?? null : null;
}

// Whether a file's leading bytes match the kind. SVG is text: optional BOM/whitespace then "<".
export function bytesMatchKind(bytes, kind) {
  if (!kind) return true;
  if (kind === "svg") return /^\uFEFF?\s*</.test(bytes.subarray(0, 64).toString("utf8"));
  const sigs = SIGNATURES[kind];
  return sigs.some((sig) => bytes.length >= sig.length && bytes.subarray(0, sig.length).equals(sig));
}

// Problems for every local url() in `css` (which lives at `fromFile`), using
// `readAsset(path)` -> Buffer | null so fixtures can supply an in-memory tree.
export function missingCssAssets(css, fromFile, readAsset, label = "css") {
  const problems = [];
  const seen = new Set();
  for (const { url, line, format } of cssUrlReferences(css)) {
    const path = resolveAssetPath(url, fromFile);
    const key = `${path}|${format}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const bytes = readAsset(path);
    if (bytes === null) { problems.push(`${label} line ${line}: url(${url}) names no committed file`); continue; }
    if (bytes.length === 0) { problems.push(`${label} line ${line}: url(${url}) is an empty file`); continue; }
    const kind = expectedAssetKind(url, format);
    if (format && !FORMAT_KIND[format]) problems.push(`${label} line ${line}: url(${url}) has unknown format("${format}")`);
    else if (!bytesMatchKind(bytes, kind)) problems.push(`${label} line ${line}: url(${url}) does not start with the ${kind} signature${format ? ` its format("${format}") promises` : ""}`);
  }
  return problems;
}

// Committed font files nothing references are dead weight that drifts
// silently (e.g. a weight dropped from @font-face but left on disk).
export function unreferencedFontFiles(fontFiles, referenced) {
  const used = new Set(referenced);
  return [...fontFiles].filter((f) => !used.has(f)).sort().map((f) => `${f} is committed but no url() in any stylesheet or inline <style> references it`);
}

export function readAssetFromDisk(path) {
  try {
    if (!statSync(path).isFile()) return null;
    return readFileSync(path);
  } catch {
    return null;
  }
}

export function fontFilesUnder(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...fontFilesUnder(full));
    else if (/\.(?:woff2?|ttf|otf)$/i.test(name)) out.push(relative(ROOT, full));
  }
  return out.sort();
}

// ---------------------------------------------------------------------------
// Motion: `scroll-behavior: smooth` animates every in-page anchor jump, which
// users who asked the OS for reduced motion must not get. Every such
// declaration has to sit inside an `@media` block whose query includes
// `(prefers-reduced-motion: no-preference)`, at any nesting depth. Returns one
// problem per unguarded declaration with its line.
// ---------------------------------------------------------------------------

export function unguardedSmoothScroll(css, label = "css") {
  const clean = stripComments(css);
  const problems = [];
  const preludes = [];
  let preludeStart = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"' || ch === "'") {
      // Skip string contents so a ";" or "{" inside one is inert, as in cssStructureProblems.
      let j = i + 1;
      while (j < clean.length && clean[j] !== ch && clean[j] !== "\n") j += clean[j] === "\\" ? 2 : 1;
      i = j;
    } else if (ch === "{") {
      preludes.push(clean.slice(preludeStart, i).trim());
      preludeStart = i + 1;
    } else if (ch === "}") {
      preludes.pop();
      preludeStart = i + 1;
    } else if (ch === ";") {
      preludeStart = i + 1;
    } else if (clean.startsWith("scroll-behavior", i) && !/[\w-]/.test(clean[i - 1] ?? "") && /^\s*:/.test(clean.slice(i + "scroll-behavior".length))) {
      const colon = clean.indexOf(":", i);
      let end = colon + 1;
      while (end < clean.length && clean[end] !== ";" && clean[end] !== "}" && clean[end] !== "{") end++;
      const value = clean.slice(colon + 1, end).replace(/!\s*important\s*$/i, "").trim().toLowerCase();
      if (value === "smooth") {
        const guarded = preludes.some(
          (p) =>
            /^@media\b/i.test(p) &&
            /prefers-reduced-motion\s*:\s*no-preference/i.test(p) &&
            !/^@media\s+not\b/i.test(p) &&
            !/\bnot\s*\(\s*prefers-reduced-motion/i.test(p),
        );
        if (!guarded) problems.push(`${label} line ${lineOf(clean, i)}: scroll-behavior: smooth is not inside @media (prefers-reduced-motion: no-preference)`);
      }
      i = end - 1;
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Keyboard focus visibility (WCAG 2.4.7). The focus ring is painted entirely
// by CSS: a global rule for `a`/`button`/`[tabindex]` plus component rules
// that trade the outline for a box-shadow. Neither the stub-DOM tests (they
// prove keyboard *handler* logic) nor the rendered-viewport gate (it drives
// everything by mouse click) can see the ring, so two regressions ship
// silently: an `outline: none` whose box-shadow half was dropped leaves the
// control with no indicator at all, and a deleted or narrowed global rule
// takes the ring off every link and button on the site. These rules keep
// both failures loud. Zero dependencies.
// ---------------------------------------------------------------------------

// Leaf rule blocks (a prelude that is a selector, not an at-statement) with
// their declarations as [name, value] pairs, so a rule can be read together
// with what it declares. Same string/comment/paren discipline as
// cssStructureProblems; the prelude is whitespace-normalized for matching.
export function cssRuleBlocks(css) {
  const clean = stripComments(css);
  const blocks = [];
  const stack = [{ prelude: null, line: 1, text: "" }];
  const top = () => stack[stack.length - 1];
  let line = 1;
  let paren = 0;
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < clean.length && clean[j] !== ch && clean[j] !== "\n") j += clean[j] === "\\" ? 2 : 1;
      top().text += ch + " ".repeat(Math.max(0, j - i - 1)) + ch;
      i = j + 1;
      continue;
    }
    if (ch === "\n") line++;
    if (ch === "(") paren++;
    else if (ch === ")") paren--;
    if (ch === "{" && paren === 0) {
      const frame = top();
      const cut = frame.text.lastIndexOf(";") + 1;
      const prelude = frame.text.slice(cut).trim().replace(/\s+/g, " ");
      frame.text = frame.text.slice(0, cut);
      stack.push({ prelude: prelude || "?", line, text: "" });
      i++;
      continue;
    }
    if (ch === "}" && paren === 0) {
      if (stack.length > 1) {
        const frame = stack.pop();
        if (!frame.prelude.startsWith("@")) {
          const decls = splitDeclarations(frame.text).map(parseDeclaration).filter(Boolean);
          blocks.push({ prelude: frame.prelude, line: frame.line, decls });
        }
      }
      i++;
      continue;
    }
    top().text += ch;
    i++;
  }
  return blocks;
}

function parseDeclaration(chunk) {
  const m = /^([-\w]+)\s*:\s*([\s\S]+)$/.exec(chunk.trim());
  return m ? [m[1].toLowerCase(), m[2].replace(/!\s*important\s*$/i, "").trim()] : null;
}

// Comma-separated selectors of a prelude, split outside () and [].
function selectorList(prelude) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of prelude) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((s) => s.trim()).filter(Boolean);
}

// A selector that styles the focused element itself (not `:focus-within`, not
// a descendant of a focused element).
function isFocusSelector(sel) {
  return /:focus(?:-visible)?\s*$/.test(sel);
}

// `none`, `0`, `0px`, the CSS-wide keywords and `transparent` paint nothing.
const INERT_VALUE = /^(?:none|0[a-z]*|transparent|initial|inherit|unset|revert)$/i;

function outlineSuppressed(decls) {
  return decls.some(([name, value]) => (name === "outline" || name === "outline-width") && INERT_VALUE.test(value));
}

const REPLACEMENT_PROPS = new Set(["box-shadow", "border", "border-color", "background", "background-color"]);

function hasReplacementIndicator(decls) {
  return decls.some(([name, value]) => REPLACEMENT_PROPS.has(name) && !INERT_VALUE.test(value));
}

// Whether the block paints a ring a keyboard user can see: an outline whose
// width token is not zero/none and whose color is not transparent, or a
// box-shadow. A var() width cannot be resolved statically and counts as
// visible (the var-without-fallback rule already keeps it defined).
function paintsVisibleRing(decls) {
  for (const [name, value] of decls) {
    if (name === "box-shadow" && !INERT_VALUE.test(value)) return true;
    if (name === "outline" || name === "outline-width") {
      if (INERT_VALUE.test(value)) continue;
      if (/(?:^|\s)transparent(?:\s|$)/i.test(value)) continue;
      const width = value.split(/\s+/)[0].toLowerCase();
      if (INERT_VALUE.test(width)) continue;
      return true;
    }
  }
  return false;
}

// Rule 1: a block that styles a focused element may suppress the outline only
// if the same block paints a replacement (box-shadow, border, background).
export function focusSuppressionProblems(css, label = "css") {
  const problems = [];
  for (const block of cssRuleBlocks(css)) {
    if (!selectorList(block.prelude).some(isFocusSelector)) continue;
    if (outlineSuppressed(block.decls) && !hasReplacementIndicator(block.decls)) {
      problems.push(`${label} line ${block.line}: "${block.prelude}" suppresses the outline but sets no replacement indicator (box-shadow, border or background) in the same block`);
    }
  }
  return problems;
}

// Rule 2: some :focus/:focus-visible rule must paint a visible ring for every
// catch-all part (`a`, `button`, `[tabindex]`), so the global indicator
// cannot be deleted or narrowed to a subset of controls. Coverage may be
// split across blocks, but only a selector that is exactly the bare part
// (`a:focus-visible`, not `.card a:focus-visible` or `a.x:focus-visible`)
// covers it — anything else styles a subset of those elements.
export const GLOBAL_FOCUS_PARTS = ["a", "button", "[tabindex]"];

export function missingGlobalFocusRule(css, label = "css") {
  const covered = new Set();
  for (const block of cssRuleBlocks(css)) {
    if (!paintsVisibleRing(block.decls)) continue;
    for (const sel of selectorList(block.prelude)) {
      for (const part of GLOBAL_FOCUS_PARTS) {
        if (sel === `${part}:focus` || sel === `${part}:focus-visible`) covered.add(part);
      }
    }
  }
  const missing = GLOBAL_FOCUS_PARTS.filter((p) => !covered.has(p));
  if (!missing.length) return [];
  return [`${label}: no :focus rule paints a visible ring for ${missing.map((p) => `\`${p}\``).join(", ")} — the global focus indicator was deleted or narrowed (WCAG 2.4.7 Focus Visible)`];
}

// ---------------------------------------------------------------------------
// Fixture self-tests: prove every rule both passes clean input and fires.
// ---------------------------------------------------------------------------

const CLEAN_CSS = `/* header */
@import url("x.css");
:root { --bg: #000; --pad: .5rem; --font: "A;B", sans-serif; }
.a, .b:hover { color: var(--bg); padding: calc(var(--pad) * 2); background: url(data:image/png;base64,AAA=); }
@media (max-width: 36rem) {
  .c { margin: 0; content: "{"; }
  .d[data-root] { opacity: var(--missing, 1); }
}
.js .e.is-on { display: block; }
.no-js .e { display: none; }
.f { --i: 2; animation-delay: calc(var(--i) * 1s); height: var(--hero-h); }
a:focus-visible, button:focus-visible, [tabindex]:focus-visible { outline: 2px solid var(--bg); }
.g:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--bg); }
`;

const CLEAN_HTML = `<!doctype html><html lang="en" class="no-js"><head><title>t</title>
<link rel="stylesheet" href="https://fonts.example/css?x">
<link rel="stylesheet" href="/style.css">
<style>.inline-only { color: red; }</style>
<script>document.documentElement.classList.replace('no-js', 'js');</script>
<script type="application/ld+json">{"a":"classList.add('ld-ghost')"}</script>
</head><body data-root>
<div class="f" style="--n: 3"></div>
<script>
  var el = document.querySelector('.e');
  el.classList.toggle('is-on', true);
  el.classList.add("inline-only", 'state-only');
  if (el.classList.contains('state-only')) {}
  el.style.setProperty('--hero-h', '10px');
  document.querySelectorAll('.js .e').length;
</script>
</body></html>`;

test("fixture: contrastRatio matches the WCAG reference values", () => {
  assert.equal(contrastRatio("000000", "ffffff").toFixed(2), "21.00");
  assert.equal(contrastRatio("ffffff", "ffffff").toFixed(2), "1.00");
  assert.equal(contrastRatio("7d7460", "14110b").toFixed(2), "4.07");
});

test("fixture: a passing palette pair is clean and a failing one is reported per palette and token", () => {
  const ok = ":root { --bg: #000000; --ink: #ffffff; }";
  assert.deepEqual(paletteContrastProblems(ok), []);
  const bad = ":root { --bg: #14110b; --ink-3: #7d7460; }\n@media (prefers-color-scheme: light) {\n  :root { --bg: #f6efe0; --ink-3: #8a7f68; }\n}";
  const problems = paletteContrastProblems(bad, "s.css");
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^s\.css: dark palette --ink-3 #7d7460 on --bg #14110b is 4\.07:1/);
  assert.match(problems[1], /^s\.css: light palette --ink-3 #8a7f68 on --bg #f6efe0 is 3\.45:1/);
});

test("fixture: the light palette inherits tokens it does not redefine, and commented or non-hex tokens are skipped", () => {
  const css = "/* :root { --ink: #000000; } */\n:root { --bg: #000000; --ink: #ffffff; --honey: var(--x); }\n@media (prefers-color-scheme: light) { :root { --bg: #ffffff; } }";
  const problems = paletteContrastProblems(css);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /light palette --ink #ffffff on --bg #ffffff is 1\.00:1/);
});

test("fixture: a top-level :root after the light media block still counts toward the dark palette", () => {
  const css = "@media (prefers-color-scheme: light) { :root { --bg: #ffffff; --ink: #000000; } }\n:root { --bg: #000000; --ink: #101010; }";
  const problems = paletteContrastProblems(css, "s.css");
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^s\.css: dark palette --ink #101010 on --bg #000000 is 1\.10:1/);
});

test("fixture: a filled button pair under 4.5:1 is reported", () => {
  const css = ":root { --honey: #b8791a; --honey-ink: #fff8e8; }";
  assert.match(paletteContrastProblems(css).join("\n"), /--honey-ink #fff8e8 on --honey #b8791a is 3\.43:1/);
});

test("fixture: contrast coverage is clean for composed pairs and reports unmeasured tokens and combinations", () => {
  const ok = ":root { --ink: #ffffff; --ink-2: #cccccc; --bg: #000000; --bg-2: #111111; --honey: #e0a33a; --honey-ink: #14110b; --line: #332c1e; }\n" +
    "body { background: var(--bg); color: var(--ink); }\n" +
    ".muted { color: var(--ink-2); }\n" +
    ".btn { background: var(--honey); color: var(--honey-ink); }\n" +
    ".dot { background: var(--line); }";
  assert.deepEqual(contrastCoverageProblems(ok), []);
  const drift = ":root { --ink: #ffffff; --bg: #000000; --honey: #e0a33a; --honey-ink: #14110b; }\n" +
    "body { background: var(--bg); color: var(--ink); }\n" +
    ".new { color: var(--ink-9); }\n" +
    ".panel { background: var(--panel); color: var(--ink); }\n" +
    ".odd { background: var(--honey); color: var(--ink); }";
  const problems = contrastCoverageProblems(drift, "s.css");
  assert.equal(problems.length, 4);
  assert.match(problems[0], /^s\.css line 3: "\.new" paints text with --ink-9, which no contrast entry covers/);
  assert.match(problems[1], /^s\.css line 4: "\.panel" fills with --panel, which no contrast entry covers/);
  assert.match(problems[2], /^s\.css line 4: "\.panel" composes --ink on --panel, a pair no contrast entry covers/);
  assert.match(problems[3], /^s\.css line 5: "\.odd" composes --ink on --honey, a pair no contrast entry covers/);
});

test("fixture: contrast coverage skips values that are not a sole var() and properties that are not text or fill", () => {
  const css = ":root { --ink: #ffffff; --bg: #000000; --line: #332c1e; }\n" +
    "body { background: var(--bg); color: var(--ink); }\n" +
    ".grad { background: linear-gradient(160deg, var(--bg), var(--line)); color: var(--ink); }\n" +
    ".mix { background: color-mix(in srgb, var(--bg) 86%, transparent); }\n" +
    ".shorthand { background: var(--bg) center; color: inherit; }\n" +
    ".lit { color: #1c1710; border-color: var(--line); text-decoration-color: var(--line); }";
  assert.deepEqual(contrastCoverageProblems(css), []);
});

test("fixture: clean CSS and page pass every rule", () => {
  assert.deepEqual(cssStructureProblems(CLEAN_CSS), []);
  const defs = new Set([...cssCustomPropertyDefinitions(CLEAN_CSS), ...pageCustomPropertyDefinitions(CLEAN_HTML)]);
  assert.deepEqual([...defs].sort(), ["--bg", "--font", "--hero-h", "--i", "--n", "--pad"]);
  assert.deepEqual(undefinedCustomProperties(CLEAN_CSS, defs), []);
  assert.deepEqual(scriptSetProperties(CLEAN_HTML), ["--hero-h"]);
  assert.deepEqual(unconsumedScriptProperties(CLEAN_HTML, CLEAN_CSS, "page"), []);
  assert.deepEqual(scriptToggledClasses(CLEAN_HTML), ["inline-only", "is-on", "js", "no-js", "state-only"]);
  assert.deepEqual(unstyledScriptClasses(CLEAN_HTML, CLEAN_CSS, "page"), []);
  assert.deepEqual(cssDataSelectors(CLEAN_CSS), ["data-root"]);
  assert.deepEqual(missingCssDataSelectors(CLEAN_CSS, [markupOnly(CLEAN_HTML)]), []);
  assert.deepEqual(localStylesheetHrefs(CLEAN_HTML), ["/style.css"]);
  assert.deepEqual(unguardedSmoothScroll(CLEAN_CSS), []);
  assert.deepEqual(focusSuppressionProblems(CLEAN_CSS), []);
  assert.deepEqual(missingGlobalFocusRule(CLEAN_CSS), []);
});

test("fixture: unbalanced braces are reported with the opening line", () => {
  assert.deepEqual(cssStructureProblems(`.a {\n color: red;\n.b { margin: 0; }\n`), ['css line 1: unclosed "{" for ".a"']);
  assert.deepEqual(cssStructureProblems(`.a { color: red; }\n}\n`), ['css line 2: unexpected "}"']);
  assert.deepEqual(cssStructureProblems(`@media (x) {\n .a { color: red; }\n`), ['css line 1: unclosed "{" for "@media (x)"']);
});

test("fixture: unterminated comment, string and paren are reported", () => {
  assert.deepEqual(cssStructureProblems(`.a { color: red; }\n/* never closed\n.b { }`), ["css line 2: unterminated comment"]);
  assert.deepEqual(cssStructureProblems(`.a { content: "oops;\n}`), ["css line 1: unterminated string"]);
  assert.deepEqual(cssStructureProblems(`.a { width: calc(1px + (2px); }`), ['css: 1 unclosed "("', 'css line 1: unclosed "{" for ".a"']);
});

test("fixture: a declaration without a colon or value is reported in its rule", () => {
  assert.deepEqual(cssStructureProblems(`.a {\n color red;\n margin: ;\n padding: 0;\n}`), [
    'css line 1: malformed declaration "color red" in ".a"',
    'css line 1: malformed declaration "margin:" in ".a"',
  ]);
  assert.deepEqual(cssStructureProblems(`.a { color: red; }\nstray text;\n.b { }`), ['css line 1: top-level text "stray text" is not a rule or at-statement']);
  // Bare text that runs into a "{" is a (strange) selector, not stray text — CSS parses it the same way.
  assert.deepEqual(cssStructureProblems(`.a { color: red; }\nstray text\n.b { }`), []);
  assert.deepEqual(cssStructureProblems(`{ color: red; }`), ['css line 1: "{" without a selector or at-rule prelude']);
});

test("fixture: semicolons and braces inside strings, url() and comments are inert", () => {
  const css = `.a { content: ";{}"; background: url(data:x;base64,Zm9v); /* } { ; */ font-family: 'A;B'; }`;
  assert.deepEqual(cssStructureProblems(css), []);
});

test("fixture: a var() with no definition anywhere is reported once with its first line", () => {
  const css = `.a { color: var(--ghost); }\n.b { color: var(--ghost); background: var(--other, red); }`;
  assert.deepEqual(undefinedCustomProperties(css, new Set(["--bg"])), [
    "css line 1: var(--ghost) has no fallback and --ghost is defined nowhere (stylesheet, inline style= or script setProperty)",
  ]);
  assert.deepEqual(undefinedCustomProperties(css, new Set(["--ghost"])), []);
});

test("fixture: definitions inside comments or script text do not count", () => {
  assert.deepEqual([...cssCustomPropertyDefinitions(`/* --nope: 1; */ .a { --yes: 1; }`)], ["--yes"]);
  const html = `<html><body><script type="application/ld+json">{"s":"--ld: 1"}</script><script>var s = 'style=\"--txt: 1\"';</script><div style="--real: 2; color: red"></div></body></html>`;
  assert.deepEqual([...pageCustomPropertyDefinitions(html)], ["--real"]);
});

test("fixture: a property the script sets that CSS never reads is reported", () => {
  const html = `<html><body><script>el.style.setProperty('--measured', '1px'); el.style.setProperty("--read", "2px");</script></body></html>`;
  assert.deepEqual(unconsumedScriptProperties(html, `.a { height: var(--read, 0); }`, "page"), [
    "page: script sets --measured via setProperty but no var(--measured) reads it in CSS",
  ]);
});

test("fixture: a class the script toggles with no CSS rule and no script read is reported", () => {
  const html = `<html><body><script>
    el.classList.add('styled', 'js-only');
    el.classList.toggle('orphan', cond);
    el.classList.remove("gone");
    if (el.classList.contains('js-only')) {}
  </script></body></html>`;
  assert.deepEqual(scriptToggledClasses(html), ["gone", "js-only", "orphan", "styled"]);
  assert.deepEqual(unstyledScriptClasses(html, `.styled { color: red; } .x.gone { display: none; }`, "page"), [
    'page: inline script toggles class "orphan" but no CSS rule or script selector references .orphan',
  ]);
});

test("fixture: toggle's force argument and non-identifier literals are not class names", () => {
  const html = `<html><body><script>el.classList.toggle('is-over', length > 'MAX'); el.classList.add('' + x);</script></body></html>`;
  assert.deepEqual(scriptToggledClasses(html), ["is-over"]);
});

test("fixture: class selectors are not confused with decimals, file extensions or strings", () => {
  const css = `.real { width: .5rem; transition: all .55s; background: url(img/logo.png); content: ".fake"; } .also-real { }`;
  assert.deepEqual([...cssClassSelectors(css)].sort(), ["also-real", "real"]);
});

test("fixture: an inline <style> rule satisfies a toggled class", () => {
  const html = `<html><head><style>.only-inline { color: red; }</style></head><body><script>el.classList.add('only-inline');</script></body></html>`;
  assert.deepEqual(unstyledScriptClasses(html, ``, "page"), []);
});

test("fixture: scroll-behavior: smooth passes only inside a prefers-reduced-motion: no-preference media block", () => {
  assert.deepEqual(unguardedSmoothScroll(`@media (prefers-reduced-motion: no-preference) { html { scroll-behavior: smooth; } }`), []);
  assert.deepEqual(unguardedSmoothScroll(`@media screen and (prefers-reduced-motion:no-preference) {\n .a { color: red; }\n html { scroll-behavior: smooth }\n}`), []);
  assert.deepEqual(unguardedSmoothScroll(`@media (prefers-reduced-motion: no-preference) { @supports (scroll-behavior: smooth) { html { scroll-behavior: smooth; } } }`), []);
  assert.deepEqual(unguardedSmoothScroll(`html { scroll-behavior: auto; }\n.a { -ms-scroll-behavior: smooth; overflow-scroll-behavior: smooth; }`), []);
  assert.deepEqual(unguardedSmoothScroll(`/* html { scroll-behavior: smooth; } */\n.a { content: "x"; }`), []);
  assert.deepEqual(unguardedSmoothScroll(``), []);
});

test("fixture: an unguarded, wrongly guarded, !important or last-in-block scroll-behavior: smooth is reported with its line", () => {
  assert.deepEqual(unguardedSmoothScroll(`html {\n scroll-behavior: smooth;\n}`, "style.css"), [
    "style.css line 2: scroll-behavior: smooth is not inside @media (prefers-reduced-motion: no-preference)",
  ]);
  assert.deepEqual(unguardedSmoothScroll(`@media (prefers-reduced-motion: reduce) { html { scroll-behavior: smooth; } }`), [
    "css line 1: scroll-behavior: smooth is not inside @media (prefers-reduced-motion: no-preference)",
  ]);
  assert.deepEqual(unguardedSmoothScroll(`@media (min-width: 40em) { html { scroll-behavior: smooth; } }`).length, 1);
  assert.deepEqual(unguardedSmoothScroll(`@supports (prefers-reduced-motion: no-preference) { html { scroll-behavior: smooth; } }`).length, 1);
  assert.deepEqual(unguardedSmoothScroll(`html { scroll-behavior: smooth !important; }`).length, 1);
  assert.deepEqual(unguardedSmoothScroll(`html { scroll-behavior: SMOOTH }`).length, 1);
  assert.deepEqual(unguardedSmoothScroll(`@media (prefers-reduced-motion: no-preference) { html { scroll-behavior: smooth; } }\nhtml { scroll-behavior: smooth; }`).map((e) => /line (\d+)/.exec(e)[1]), ["2"]);
  assert.deepEqual(unguardedSmoothScroll(`html { scroll-behavior: smooth; }\n.a { scroll-behavior: smooth; }`).length, 2);
  // A "{" inside a string must not leave a guarding prelude on the stack.
  assert.deepEqual(unguardedSmoothScroll(`@media (prefers-reduced-motion: no-preference) { .c { content: "{"; } }\nhtml { scroll-behavior: smooth; }`).map((e) => /line (\d+)/.exec(e)[1]), ["2"]);
  assert.deepEqual(unguardedSmoothScroll(`@media (prefers-reduced-motion: no-preference) { .c { content: '{'; } }\n.d[data-x="}"] { scroll-behavior: smooth; }`).length, 1);
  // A negated no-preference query is the opposite of a guard.
  assert.deepEqual(unguardedSmoothScroll(`@media not (prefers-reduced-motion: no-preference) { html { scroll-behavior: smooth } }`).length, 1);
  assert.deepEqual(unguardedSmoothScroll(`@media not all and (prefers-reduced-motion: no-preference) { html { scroll-behavior: smooth } }`).length, 1);
  assert.deepEqual(unguardedSmoothScroll(`@media screen and (not (prefers-reduced-motion: no-preference)) { html { scroll-behavior: smooth } }`).length, 1);
  // A prelude mentioning scroll-behavior must not hide the declarations nested inside it.
  assert.deepEqual(unguardedSmoothScroll(`@supports (scroll-behavior: smooth) {\n html { scroll-behavior: smooth; }\n}`).map((e) => /line (\d+)/.exec(e)[1]), ["2"]);
});

test("fixture: a :focus rule may suppress the outline only when the same block paints a replacement", () => {
  assert.deepEqual(focusSuppressionProblems(`.a:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--bg); }`), []);
  assert.deepEqual(focusSuppressionProblems(`.a:focus { outline: 0; border-color: var(--honey); }`), []);
  assert.deepEqual(focusSuppressionProblems(`.a:focus-visible { outline: 2px solid red; }`), []);
  assert.deepEqual(focusSuppressionProblems(`.a:focus { outline-width: 2px; }`), []);
  // Not a focus rule, or a focus rule with nothing suppressed.
  assert.deepEqual(focusSuppressionProblems(`.a:hover { outline: none; }`), []);
  assert.deepEqual(focusSuppressionProblems(`.a:focus-within { outline: none; }`), []);
  assert.deepEqual(focusSuppressionProblems(`.a:focus-visible .child { outline: none; }`), []);
  assert.deepEqual(focusSuppressionProblems(`/* .a:focus-visible { outline: none; } */ .b { color: red; }`), []);
  assert.deepEqual(focusSuppressionProblems(`.b { content: "}"; }\n.a:focus-visible { outline: none; background: var(--bg); }`), []);
  // Suppressed with no replacement in the same block: reported with its line.
  assert.deepEqual(focusSuppressionProblems(`.a:focus-visible { outline: none; }`, "style.css"), [
    'style.css line 1: ".a:focus-visible" suppresses the outline but sets no replacement indicator (box-shadow, border or background) in the same block',
  ]);
  assert.deepEqual(focusSuppressionProblems(`@media (min-width: 40em) {\n  .a:focus-visible { outline-width: 0; }\n}`, "style.css"), [
    'style.css line 2: ".a:focus-visible" suppresses the outline but sets no replacement indicator (box-shadow, border or background) in the same block',
  ]);
  // An inert replacement value is no replacement.
  assert.deepEqual(focusSuppressionProblems(`.a:focus-visible { outline: none; box-shadow: none; }`).length, 1);
  assert.deepEqual(focusSuppressionProblems(`.a:focus-visible { outline: 0; background: transparent; }`).length, 1);
  assert.deepEqual(focusSuppressionProblems(`.a:focus-visible { outline: 0; border: 0; }`).length, 1);
  // A mixed :hover/:focus-visible selector list still guards its focus half.
  assert.deepEqual(focusSuppressionProblems(`.a:hover,\n.b:focus-visible { outline: none; color: red; }`), [
    'css line 2: ".a:hover, .b:focus-visible" suppresses the outline but sets no replacement indicator (box-shadow, border or background) in the same block',
  ]);
  // A backslash-escaped quote inside a string and a "{" with no prelude are
  // walked without tripping the block scanner (cssStructureProblems flags the
  // prelude-less "{" separately).
  assert.deepEqual(focusSuppressionProblems(`.a:focus-visible { content: "a\\"b { ; }"; outline: none; box-shadow: 0 0 0 2px red; }`), []);
  assert.deepEqual(focusSuppressionProblems(`{ outline: none; }`), []);
});

test("fixture: the global a/button/[tabindex] focus ring cannot be deleted or narrowed", () => {
  const ring = `a:focus-visible, button:focus-visible, [tabindex]:focus-visible {\n  outline: 2px solid var(--focus);\n}`;
  assert.deepEqual(missingGlobalFocusRule(ring), []);
  // Coverage may be split across blocks, and :focus counts like :focus-visible.
  assert.deepEqual(missingGlobalFocusRule(`a:focus { outline: 2px solid red; }\nbutton:focus-visible, [tabindex]:focus-visible { box-shadow: 0 0 0 2px red; }`), []);
  // A box-shadow ring counts; a rule without a ring does not.
  assert.deepEqual(missingGlobalFocusRule(`a:focus-visible, button:focus-visible, [tabindex]:focus-visible { box-shadow: 0 0 0 2px red; }`), []);
  assert.deepEqual(missingGlobalFocusRule(`a:focus-visible, button:focus-visible, [tabindex]:focus-visible { outline-offset: 2px; }`, "s.css"), [
    "s.css: no :focus rule paints a visible ring for `a`, `button`, `[tabindex]` — the global focus indicator was deleted or narrowed (WCAG 2.4.7 Focus Visible)",
  ]);
  // Deleted, narrowed to a subset, or made invisible.
  assert.deepEqual(missingGlobalFocusRule(``).length, 1);
  assert.deepEqual(missingGlobalFocusRule(`a:focus-visible, [tabindex]:focus-visible { outline: 2px solid red; }`).length, 1);
  assert.deepEqual(missingGlobalFocusRule(`a:focus-visible, button:focus-visible, [tabindex]:focus-visible { outline: none; }`).length, 1);
  assert.deepEqual(missingGlobalFocusRule(`a:focus-visible, button:focus-visible, [tabindex]:focus-visible { outline: 2px solid transparent; }`).length, 1);
  assert.deepEqual(missingGlobalFocusRule(`a:focus-visible { outline: 0 solid red; }`).length, 1);
  // A rule for a descendant of a focused element, or a narrowed compound, covers nothing.
  assert.deepEqual(missingGlobalFocusRule(`.card a:focus-visible { outline: 2px solid red; }`).length, 1);
  assert.deepEqual(missingGlobalFocusRule(`a:focus-visible .child { outline: 2px solid red; }`).length, 1);
  assert.deepEqual(missingGlobalFocusRule(`a.x:focus-visible { outline: 2px solid red; }`).length, 1);
});

test("fixture: a CSS data-* selector that no page's markup carries is reported", () => {
  const css = `[data-live] { } .x[data-dead="1"] { }`;
  const markup = markupOnly(`<html><body data-live><script>'<div data-dead>'</script></body></html>`);
  assert.deepEqual(missingCssDataSelectors(css, [markup]), ["css: selector [data-dead] matches no element in any committed page"]);
});

test("fixture: only local stylesheet hrefs are collected", () => {
  const html = `<html><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X">
<link rel="stylesheet" href="//cdn.example/x.css">
<link rel="preload" href="/not-a-stylesheet.css" as="style">
<link rel="stylesheet" href="/style.css?v=3">
<link href='theme.css' rel='stylesheet'>
<script>'<link rel="stylesheet" href="/ghost.css">'</script></head></html>`;
  assert.deepEqual(localStylesheetHrefs(html), ["/style.css", "theme.css"]);
});

test("fixture: url() references skip data:, external, fragment and empty URLs and keep format() hints", () => {
  const css = `@font-face { src: url(/assets/fonts/A.woff2) format('woff2'), url("/assets/fonts/A.woff") format("woff"); }
.a { background: url(data:image/png;base64,AAA=), url('https://cdn.example/x.png'), url(//cdn.example/y.png), url(#grad), url(); }
.b { background-image: url( "img/bee.svg?v=2#frag" ); cursor: url(../cur.png) 4 4, auto; }
/* url(/commented-out.png) */`;
  assert.deepEqual(cssUrlReferences(css), [
    { url: "/assets/fonts/A.woff2", line: 1, format: "woff2" },
    { url: "/assets/fonts/A.woff", line: 1, format: "woff" },
    { url: "img/bee.svg", line: 3, format: null },
    { url: "../cur.png", line: 3, format: null },
  ]);
  assert.equal(resolveAssetPath("/assets/x.png", join(ROOT, "a", "b.css")), join(ROOT, "assets", "x.png"));
  assert.equal(resolveAssetPath("../x.png", join(ROOT, "a", "b.css")), join(ROOT, "x.png"));
});

test("fixture: the expected kind comes from format() first, then the extension", () => {
  assert.equal(expectedAssetKind("/f.woff2", null), "woff2");
  assert.equal(expectedAssetKind("/f.bin", "woff2"), "woff2");
  assert.equal(expectedAssetKind("/f.woff2", "truetype-variations"), "truetype");
  assert.equal(expectedAssetKind("/f.JPEG", null), "jpg");
  assert.equal(expectedAssetKind("/f.svg", null), "svg");
  assert.equal(expectedAssetKind("/f.unknownext", null), null);
  assert.ok(bytesMatchKind(Buffer.from("wOF2\u0000rest"), "woff2"));
  assert.ok(!bytesMatchKind(Buffer.from("wOFF\u0000rest"), "woff2"));
  assert.ok(bytesMatchKind(Buffer.from("\uFEFF  <svg xmlns='x'/>"), "svg"));
  assert.ok(!bytesMatchKind(Buffer.from("PK\u0003\u0004"), "svg"));
  assert.ok(bytesMatchKind(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]), "png"));
  assert.ok(bytesMatchKind(Buffer.from("anything"), null));
});

test("fixture: clean asset references pass and every failure mode is reported once with its line", () => {
  const tree = new Map([
    [join(ROOT, "assets", "fonts", "ok.woff2"), Buffer.from("wOF2\u0000\u0001")],
    [join(ROOT, "assets", "fonts", "wrong.woff2"), Buffer.from("wOFF\u0000\u0001")],
    [join(ROOT, "assets", "fonts", "empty.woff2"), Buffer.alloc(0)],
    [join(ROOT, "img", "bee.svg"), Buffer.from("<svg/>")],
    [join(ROOT, "img", "not-really.png"), Buffer.from("<html>404</html>")],
  ]);
  const readAsset = (p) => (tree.has(p) ? tree.get(p) : null);
  const from = join(ROOT, "style.css");
  assert.deepEqual(missingCssAssets(`@font-face { src: url(/assets/fonts/ok.woff2) format('woff2'); }\n.a { background: url(img/bee.svg); }`, from, readAsset), []);
  const bad = `@font-face { src: url(/assets/fonts/wrong.woff2) format('woff2'); }
@font-face { src: url(/assets/fonts/gone.woff2) format('woff2'); }
@font-face { src: url(/assets/fonts/empty.woff2) format('woff2'); }
@font-face { src: url(/assets/fonts/ok.woff2) format('eot'); }
.a { background: url(img/not-really.png); }
.b { background: url(/assets/fonts/gone.woff2) format('woff2'); }`;
  assert.deepEqual(missingCssAssets(bad, from, readAsset, "style.css"), [
    'style.css line 1: url(/assets/fonts/wrong.woff2) does not start with the woff2 signature its format("woff2") promises',
    "style.css line 2: url(/assets/fonts/gone.woff2) names no committed file",
    "style.css line 3: url(/assets/fonts/empty.woff2) is an empty file",
    'style.css line 4: url(/assets/fonts/ok.woff2) has unknown format("eot")',
    "style.css line 5: url(img/not-really.png) does not start with the png signature",
  ]);
  // A relative url() inside a page's inline <style> resolves against that page's directory.
  const pageTree = new Map([[join(ROOT, "stories", "img", "x.svg"), Buffer.from("<svg/>")]]);
  assert.deepEqual(missingCssAssets(`.a { background: url(img/x.svg); }`, join(ROOT, "stories", "index.html"), (p) => pageTree.get(p) ?? null), []);
  assert.deepEqual(missingCssAssets(`.a { background: url(img/x.svg); }`, join(ROOT, "index.html"), (p) => pageTree.get(p) ?? null, "index.html:5"), [
    "index.html:5 line 1: url(img/x.svg) names no committed file",
  ]);
});

test("fixture: a committed font file no stylesheet references is reported", () => {
  assert.deepEqual(unreferencedFontFiles(["assets/fonts/a.woff2", "assets/fonts/b.woff2"], ["assets/fonts/b.woff2"]), [
    "assets/fonts/a.woff2 is committed but no url() in any stylesheet or inline <style> references it",
  ]);
  assert.deepEqual(unreferencedFontFiles(["assets/fonts/a.woff2"], ["assets/fonts/a.woff2"]), []);
});

test("fixture: an unquoted stylesheet href and a single-quoted style= attribute are read like quoted ones", () => {
  assert.deepEqual(localStylesheetHrefs(`<html><head><link rel=stylesheet href=/bare.css?v=1></head></html>`), ["/bare.css"]);
  assert.deepEqual([...pageCustomPropertyDefinitions(`<html><body><div style='--sq: 1; color: red'></div></body></html>`)], ["--sq"]);
});

test("fixture: stripComments blanks an unterminated comment to the end without changing the length", () => {
  const css = ".a { color: red; }\n/* never\nclosed";
  const out = stripComments(css);
  assert.equal(out.length, css.length);
  assert.equal(out, ".a { color: red; }\n        \n      ");
});

test("fixture: a backslash-escaped quote inside a string is inert and an extra \")\" is reported", () => {
  assert.deepEqual(cssStructureProblems(`.a { content: "a\\"b;{"; }`), []);
  assert.deepEqual(cssStructureProblems(`.a { width: calc(1px)); }`), ['css line 1: unexpected ")"']);
  assert.deepEqual(unguardedSmoothScroll(`.a { content: "\\"{"; }\nhtml { scroll-behavior: smooth; }`).map((e) => /line (\d+)/.exec(e)[1]), ["2"]);
  assert.deepEqual(unguardedSmoothScroll(`scroll-behavior: smooth`).map((e) => /line (\d+)/.exec(e)[1]), ["1"]);
});

test("fixture: a url() with no extension and no format() has no expected kind", () => {
  assert.equal(expectedAssetKind("/assets/fonts/bare", null), null);
  assert.ok(bytesMatchKind(Buffer.from("anything"), expectedAssetKind("/assets/fonts/bare", null)));
});

test("fixture: readAssetFromDisk returns null for a directory or a missing path and bytes for a file", () => {
  assert.equal(readAssetFromDisk(join(ROOT, "assets")), null);
  assert.equal(readAssetFromDisk(join(ROOT, "assets", "does-not-exist.png")), null);
  assert.ok(Buffer.isBuffer(readAssetFromDisk(join(ROOT, "style.css"))));
  assert.deepEqual(missingCssAssets(`.a { background: url(/assets); }\n.b { background: url(/assets/missing.png); }`, join(ROOT, "style.css"), readAssetFromDisk), [
    "css line 1: url(/assets) names no committed file",
    "css line 2: url(/assets/missing.png) names no committed file",
  ]);
});

test("fixture: fontFilesUnder returns nothing for a missing directory and recurses into subdirectories", () => {
  const root = mkdtempSync(join(tmpdir(), "style-contract-fonts-"));
  try {
    assert.deepEqual(fontFilesUnder(join(root, "absent")), []);
    mkdirSync(join(root, "sub", "deeper"), { recursive: true });
    writeFileSync(join(root, "a.woff2"), "wOF2");
    writeFileSync(join(root, "sub", "deeper", "b.TTF"), "\u0000\u0001\u0000\u0000");
    writeFileSync(join(root, "sub", "readme.txt"), "not a font");
    assert.deepEqual(fontFilesUnder(root), [relative(ROOT, join(root, "a.woff2")), relative(ROOT, join(root, "sub", "deeper", "b.TTF"))].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Palette contrast: the token pairs the stylesheet paints text with. The dark
// palette is the top-level `:root`; the light one is the `:root` inside
// `@media (prefers-color-scheme: light)`, which overrides it. Each pair must
// reach the WCAG 2.x AA ratio for normal-size text (4.5:1), and a pair the
// stylesheet composes that the pinned list does not carry fails the coverage
// rule below, so a new pair cannot opt out of the ratio check silently.
// ---------------------------------------------------------------------------

export const CONTRAST_MIN = 4.5;
// --honey-deep paints .fit-join's text and fills .btn-primary:hover (whose
// text stays --honey-ink), so it belongs on both sides of the pair list.
const TEXT_TOKENS = ["--ink", "--ink-2", "--ink-3", "--honey", "--honey-deep"];
const SURFACE_TOKENS = ["--bg", "--bg-2", "--bg-3"];
const FILLED_PAIRS = [["--honey-ink", "--honey"], ["--honey-ink", "--honey-deep"], ["--cta-accent-ink", "--cta-accent"], ["--cta-accent-ink", "--cta-accent-deep"]];

function rootBlocks(css) {
  const clean = stripComments(css);
  const light = /@media\s*\(\s*prefers-color-scheme\s*:\s*light\s*\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(clean);
  const lightRange = light ? [light.index, light.index + light[0].length] : null;
  let dark = "";
  for (const m of clean.matchAll(/(^|\})\s*:root\s*\{([^}]*)\}/g)) {
    const at = m.index + m[0].indexOf(":root");
    if (!lightRange || at < lightRange[0] || at > lightRange[1]) dark += m[2] + ";";
  }
  return { dark, light: light ? light[1] : "" };
}

function hexTokens(block) {
  const out = {};
  for (const m of block.matchAll(/(--[\w-]+)\s*:\s*#([0-9a-f]{6})\s*(?=;|$)/gi)) out[m[1]] = m[2].toLowerCase();
  return out;
}

export function contrastRatio(a, b) {
  const lum = (hex) => {
    const [r, g, bl] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Problems for every token pair under 4.5:1, per palette. A pair is skipped
// when either token is not a plain #rrggbb in that palette; the light palette
// inherits what it does not redefine from the dark one.
export function paletteContrastProblems(css, rel = "css") {
  const { dark, light } = rootBlocks(css);
  const palettes = { dark: hexTokens(dark) };
  if (light) palettes.light = { ...palettes.dark, ...hexTokens(light) };
  const pairs = [...TEXT_TOKENS.flatMap((fg) => SURFACE_TOKENS.map((bg) => [fg, bg])), ...FILLED_PAIRS];
  const problems = [];
  for (const [name, tokens] of Object.entries(palettes)) {
    for (const [fg, bg] of pairs) {
      if (!tokens[fg] || !tokens[bg]) continue;
      const ratio = contrastRatio(tokens[fg], tokens[bg]);
      if (ratio < CONTRAST_MIN) problems.push(`${rel}: ${name} palette ${fg} #${tokens[fg]} on ${bg} #${tokens[bg]} is ${ratio.toFixed(2)}:1, below ${CONTRAST_MIN}:1`);
    }
  }
  return problems;
}

// The tokens each side of the pair list covers, and the pairs themselves,
// derived from the pinned constants above so the two rules cannot disagree.
const COVERED_TEXT = new Set([...TEXT_TOKENS, ...FILLED_PAIRS.map(([fg]) => fg)]);
const COVERED_SURFACE = new Set([...SURFACE_TOKENS, ...FILLED_PAIRS.map(([, bg]) => bg)]);
const COVERED_PAIR = new Set([...TEXT_TOKENS.flatMap((fg) => SURFACE_TOKENS.map((bg) => `${fg} ${bg}`)), ...FILLED_PAIRS.map(([fg, bg]) => `${fg} ${bg}`)]);

// Backgrounds that never sit under text: the carousel indicator dots and the
// hero hairline fill with the border token. A token may join this list only
// for fills that paint no text; anything text sits on belongs in
// SURFACE_TOKENS or FILLED_PAIRS.
const DECORATIVE_SURFACES = new Set(["--line"]);

// The token of a declaration whose value is exactly one var() use — no
// fallback, no color-mix, no gradient. Only such a value pairs a token with
// the rule's other side directly; blended backgrounds are out of scope.
const soleVarToken = (value) => /^var\(\s*(--[\w-]+)\s*\)$/.exec(value)?.[1] ?? null;

// Problems for every text/surface token the stylesheet composes that no
// contrast entry covers. paletteContrastProblems pins the pairs it is handed;
// this rule keeps that list from going stale — a `color:` token nobody
// measured, a fill under declared text, or a combination the pinned cross
// product never included each fail naming the rule that composes it, so
// opting out of the contrast gate is a loud decision, not a silent default.
export function contrastCoverageProblems(css, rel = "css") {
  const problems = [];
  for (const block of cssRuleBlocks(css)) {
    const text = block.decls.filter(([name]) => name === "color").map(([, value]) => soleVarToken(value)).filter(Boolean);
    const surface = block.decls.filter(([name]) => name === "background" || name === "background-color").map(([, value]) => soleVarToken(value)).filter(Boolean);
    for (const fg of text) {
      if (!COVERED_TEXT.has(fg)) problems.push(`${rel} line ${block.line}: "${block.prelude}" paints text with ${fg}, which no contrast entry covers — add it to TEXT_TOKENS or FILLED_PAIRS in scripts/style-contract.test.mjs`);
    }
    for (const bg of surface) {
      if (!COVERED_SURFACE.has(bg) && !DECORATIVE_SURFACES.has(bg)) problems.push(`${rel} line ${block.line}: "${block.prelude}" fills with ${bg}, which no contrast entry covers — add it to SURFACE_TOKENS or FILLED_PAIRS in scripts/style-contract.test.mjs`);
    }
    for (const fg of text) {
      for (const bg of surface) {
        if (!COVERED_PAIR.has(`${fg} ${bg}`)) problems.push(`${rel} line ${block.line}: "${block.prelude}" composes ${fg} on ${bg}, a pair no contrast entry covers — add it to FILLED_PAIRS in scripts/style-contract.test.mjs`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Live gate over the committed site.
// ---------------------------------------------------------------------------

const pages = htmlFiles().map((path) => ({ path, rel: relative(ROOT, path), html: readFileSync(path, "utf8") }));
const contentPages = pages.filter((p) => !isRedirectPage(p.html));

// Every local stylesheet any page links, resolved against the checkout.
const stylesheets = new Map();
for (const p of pages) {
  for (const href of localStylesheetHrefs(p.html)) {
    const file = href.startsWith("/") ? join(ROOT, href) : resolve(dirname(p.path), href);
    const rel = relative(ROOT, file);
    if (!stylesheets.has(rel)) stylesheets.set(rel, { file, pages: [] });
    stylesheets.get(rel).pages.push(p.rel);
  }
}

test("the site has committed pages and a linked local stylesheet to check", () => {
  assert.ok(contentPages.some((p) => p.rel === "index.html"));
  assert.ok(stylesheets.has("style.css"), `expected pages to link /style.css; found ${[...stylesheets.keys()].join(", ") || "none"}`);
});

for (const [rel, { file, pages: linkedBy }] of stylesheets) {
  test(`${rel}: linked by ${linkedBy.join(", ")} and present in the checkout`, () => {
    assert.ok(existsSync(file), `${rel} is linked but not committed`);
  });
}

const allMarkup = pages.map((p) => markupOnly(p.html));
const pageDefinitions = new Set();
for (const p of pages) for (const d of pageCustomPropertyDefinitions(p.html)) pageDefinitions.add(d);

for (const [rel, { file, pages: linkedBy }] of stylesheets) {
  if (!existsSync(file)) continue;
  const css = readFileSync(file, "utf8");
  const inlineDefs = new Set();
  for (const p of pages) for (const s of inlineStyles(p.html)) for (const d of cssCustomPropertyDefinitions(s.css)) inlineDefs.add(d);
  const definitions = new Set([...cssCustomPropertyDefinitions(css), ...pageDefinitions, ...inlineDefs]);

  test(`${rel}: comments, strings, braces and parens balance and every declaration is name: value`, () => {
    assert.deepEqual(cssStructureProblems(css, rel), []);
  });

  test(`${rel}: every text and button token pair reaches WCAG AA (4.5:1) in the dark and light palettes`, () => {
    assert.deepEqual(paletteContrastProblems(css, rel), []);
  });

  test(`${rel}: every composed text/surface token pair has a contrast entry`, () => {
    assert.deepEqual(contrastCoverageProblems(css, rel), []);
  });

  test(`${rel}: every var(--x) without a fallback names a custom property defined somewhere`, () => {
    assert.deepEqual(undefinedCustomProperties(css, definitions, rel), []);
  });

  test(`${rel}: every [data-*] selector matches an element in some committed page`, () => {
    assert.deepEqual(missingCssDataSelectors(css, allMarkup, rel), []);
  });

  for (const p of contentPages.filter((cp) => linkedBy.includes(cp.rel))) {
    test(`${p.rel}: every class its inline scripts toggle is styled by ${rel} or read back by a script`, () => {
      assert.deepEqual(unstyledScriptClasses(p.html, css, p.rel), []);
    });

    test(`${p.rel}: every custom property its inline scripts set is read by ${rel}`, () => {
      assert.deepEqual(unconsumedScriptProperties(p.html, css, p.rel), []);
    });
  }
}

for (const p of pages) {
  for (const s of inlineStyles(p.html)) {
    test(`${p.rel}: inline <style> at line ${s.line} is structurally sound`, () => {
      assert.deepEqual(cssStructureProblems(s.css, `${p.rel}:${s.line}`), []);
    });
  }
}

// Every local url() in the stylesheet and in each page's inline <style> must
// name a committed file whose bytes match what the reference claims it is.
const referencedAssets = new Set();
for (const [rel, { file }] of stylesheets) {
  if (!existsSync(file)) continue;
  const css = readFileSync(file, "utf8");
  for (const { url } of cssUrlReferences(css)) referencedAssets.add(relative(ROOT, resolveAssetPath(url, file)));
  test(`${rel}: every local url() names a committed file whose signature matches its format()/extension`, () => {
    assert.deepEqual(missingCssAssets(css, file, readAssetFromDisk, rel), []);
  });
}
for (const p of pages) {
  for (const s of inlineStyles(p.html)) {
    const refs = cssUrlReferences(s.css);
    if (refs.length === 0) continue;
    for (const { url } of refs) referencedAssets.add(relative(ROOT, resolveAssetPath(url, p.path)));
    test(`${p.rel}: inline <style> at line ${s.line} references only committed assets`, () => {
      assert.deepEqual(missingCssAssets(s.css, p.path, readAssetFromDisk, `${p.rel}:${s.line}`), []);
    });
  }
}

test("style.css: self-hosted @font-face files are committed and every committed font file is referenced", () => {
  const fonts = fontFilesUnder(join(ROOT, "assets", "fonts"));
  assert.ok(fonts.length > 0, "expected self-hosted fonts under assets/fonts/");
  assert.deepEqual(unreferencedFontFiles(fonts, referencedAssets), []);
});

for (const [rel, { file }] of stylesheets) {
  if (!existsSync(file)) continue;
  test(`${rel}: every scroll-behavior: smooth is inside @media (prefers-reduced-motion: no-preference)`, () => {
    assert.deepEqual(unguardedSmoothScroll(readFileSync(file, "utf8"), rel), []);
  });
}
for (const p of pages) {
  for (const s of inlineStyles(p.html)) {
    test(`${p.rel}: inline <style> at line ${s.line} guards scroll-behavior: smooth behind prefers-reduced-motion`, () => {
      assert.deepEqual(unguardedSmoothScroll(s.css, `${p.rel}:${s.line}`), []);
    });
  }
}

for (const [rel, { file }] of stylesheets) {
  if (!existsSync(file)) continue;
  const css = readFileSync(file, "utf8");
  test(`${rel}: every :focus rule that suppresses the outline replaces it in the same block`, () => {
    assert.deepEqual(focusSuppressionProblems(css, rel), []);
  });

  test(`${rel}: a visible :focus ring covers a, button and [tabindex]`, () => {
    assert.deepEqual(missingGlobalFocusRule(css, rel), []);
  });
}
for (const p of pages) {
  for (const s of inlineStyles(p.html)) {
    test(`${p.rel}: inline <style> at line ${s.line} replaces any outline it suppresses on :focus`, () => {
      assert.deepEqual(focusSuppressionProblems(s.css, `${p.rel}:${s.line}`), []);
    });
  }
}

test("index.html: the hero and ACMM state classes are the ones the stub-DOM tests exercise", () => {
  const index = contentPages.find((p) => p.rel === "index.html");
  const toggled = scriptToggledClasses(index.html);
  for (const expected of ["is-active", "is-rotating", "js", "no-js"]) {
    assert.ok(toggled.includes(expected), `expected index.html scripts to toggle "${expected}"; got ${toggled.join(", ")}`);
  }
  assert.deepEqual(scriptSetProperties(index.html), ["--hero-h", "--hero-stage-h"]);
});

test("projects/index.html: the projects carousel state classes are the ones the stub-DOM tests exercise", () => {
  const projects = contentPages.find((p) => p.rel === "projects/index.html");
  assert.ok(projects, "projects/index.html is not a content page");
  const toggled = scriptToggledClasses(projects.html);
  for (const expected of ["is-current", "js", "no-js"]) {
    assert.ok(toggled.includes(expected), `expected projects/index.html scripts to toggle "${expected}"; got ${toggled.join(", ")}`);
  }
});

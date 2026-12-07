#!/usr/bin/env node
// Static gate keeping the site menus in step across pages. The header nav
// (nav.top-nav) and footer nav (nav.foot-nav) are hand-copied into every full
// page; a link added to the home page and missed on another page fails no other
// check (#410 fixed that drift by hand for /benchmarks/ on /stories/). Every
// committed non-redirect page that has one of these menus must list the same
// links, in the same order and with the same text, as index.html. A bare
// "#section" anchor on the home page equals "/#section" elsewhere. Pages with
// no such menu (404.html) are out of scope. Each rule has a fixture self-test.
// Zero dependencies.
// Usage: node --test scripts/site-nav.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { ROOT, htmlFiles, isRedirectPage } from "./html-pages.mjs";

export const MENUS = ["top-nav", "foot-nav"];

// The <nav> whose class list contains `cls`, as its inner HTML, or null.
export function menuHtml(html, cls) {
  for (const m of html.matchAll(/<nav\b([^>]*)>([\s\S]*?)<\/nav>/gi)) {
    const c = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1]);
    if (c && (c[1] ?? c[2]).split(/\s+/).includes(cls)) return m[2];
  }
  return null;
}

// The menu's links as "href text" strings, with "#x" normalized to "/#x" and
// whitespace in the text collapsed.
export function menuLinks(inner) {
  const out = [];
  for (const m of inner.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const h = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1]);
    let href = h ? (h[1] ?? h[2]) : "";
    if (href.startsWith("#")) href = "/" + href;
    const text = m[2].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    out.push(`${href} ${text}`);
  }
  return out;
}

// Problems for one page against the home page's menus.
export function navProblems(name, html, homeHtml) {
  const problems = [];
  for (const cls of MENUS) {
    const home = menuHtml(homeHtml, cls);
    const page = menuHtml(html, cls);
    if (home === null) { problems.push(`index.html has no nav.${cls}`); continue; }
    if (page === null) continue;
    const want = menuLinks(home);
    const got = menuLinks(page);
    for (const l of want) if (!got.includes(l)) problems.push(`${name} nav.${cls} is missing "${l}" (on index.html)`);
    for (const l of got) if (!want.includes(l)) problems.push(`${name} nav.${cls} has "${l}", which index.html does not`);
    if (problems.length === 0 && want.join("\n") !== got.join("\n")) problems.push(`${name} nav.${cls} lists the index.html links in a different order`);
  }
  return problems;
}

// --- fixtures ----------------------------------------------------------------

const HOME = `<nav class="top-nav" aria-label="Site"><a href="#hive">Hive</a>\n<a href="/stories/">Stories</a>\n<a href="/x/">X</a></nav>
<nav class="foot-nav"><a href="/stories/">Contributor Stories</a><a href="https://example.org">Ex</a></nav>`;
const PAGE = `<nav class="top-nav wide" aria-label="Site"><a href="/#hive">Hive</a> <a href="/stories/" aria-current="page">Stories</a> <a href='/x/'>X</a></nav>
<nav class='foot-nav'><a href="/stories/">Contributor   Stories</a><a href="https://example.org">Ex</a></nav>`;

test("fixture: matching menus pass, with #x equal to /#x and attributes other than href ignored", () => {
  assert.deepEqual(navProblems("p.html", PAGE, HOME), []);
});

test("fixture: a link missing from a page's menu is reported", () => {
  const p = navProblems("p.html", PAGE.replace(" <a href='/x/'>X</a>", ""), HOME);
  assert.deepEqual(p, ['p.html nav.top-nav is missing "/x/ X" (on index.html)']);
});

test("fixture: an extra link or a changed label is reported", () => {
  const p = navProblems("p.html", PAGE.replace(">Ex<", ">Example<"), HOME);
  assert.deepEqual(p, [
    'p.html nav.foot-nav is missing "https://example.org Ex" (on index.html)',
    'p.html nav.foot-nav has "https://example.org Example", which index.html does not',
  ]);
});

test("fixture: the same links in another order are reported", () => {
  const p = navProblems("p.html", PAGE.replace(`<a href="/#hive">Hive</a> <a href="/stories/" aria-current="page">Stories</a>`, `<a href="/stories/">Stories</a> <a href="/#hive">Hive</a>`), HOME);
  assert.deepEqual(p, ["p.html nav.top-nav lists the index.html links in a different order"]);
});

test("fixture: a page with no menu is out of scope, a home page without one is reported", () => {
  assert.deepEqual(navProblems("404.html", "<main>Not found</main>", HOME), []);
  assert.deepEqual(navProblems("p.html", PAGE, "<main></main>"), ["index.html has no nav.top-nav", "index.html has no nav.foot-nav"]);
});

test("fixture: an anchor without href is compared by its text alone, so it cannot stand in for a real link", () => {
  assert.deepEqual(menuLinks('<a>Top</a><a href="#hive"><span>Hive</span></a>'), [" Top", "/#hive Hive"]);
});

// --- the real site -------------------------------------------------------------

test("every page's header and footer nav match index.html", () => {
  const home = readFileSync(join(ROOT, "index.html"), "utf8");
  for (const cls of MENUS) assert.ok(menuLinks(menuHtml(home, cls) ?? "").length > 0, `index.html nav.${cls} has no links`);
  let compared = 0;
  const problems = [];
  for (const file of htmlFiles()) {
    const html = readFileSync(file, "utf8");
    if (isRedirectPage(html)) continue;
    const name = relative(ROOT, file);
    if (name !== "index.html" && MENUS.some((c) => menuHtml(html, c) !== null)) compared++;
    problems.push(...navProblems(name, html, home));
  }
  assert.deepEqual(problems, []);
  assert.ok(compared > 0, "no page other than index.html has a site menu to compare (did the nav class change?)");
});

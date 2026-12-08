#!/usr/bin/env node
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const section = /<section\b[^>]*\bid="hive-in-practice"[^>]*>[\s\S]*?<\/section>/.exec(html)?.[0];
const VIDEO_ID = "bUhCBYi4dys";
const START_SECONDS = 369;
const LIGHTNING_VIDEO_ID = "TidpxLvNwFU";

function attribute(tag, name) {
  const value = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  assert.ok(value, `missing ${name} attribute`);
  return value[1].replaceAll("&amp;", "&");
}

test("Bluefin's talk follows the Hive overview and precedes the project family", () => {
  assert.ok(section, "missing Hive in practice section");
  assert.ok(html.indexOf('id="hive"') < html.indexOf(section));
  assert.ok(html.indexOf(section) < html.indexOf('id="projects"'));
  assert.match(section, /<h2 id="hive-in-practice-title">Hive in practice<\/h2>/);
  assert.match(section, /aria-labelledby="hive-in-practice-title"/);
  assert.match(section, /How Project Bluefin uses Hive/);
  assert.match(section, /Jorge Castro/);
  assert.match(section, /GitHub Universe 2026/);
  assert.match(section, /Published by GitHub/);
  assert.match(section, /<p class="kicker">Talks &amp; demos<\/p>/);
  assert.match(section, /Maintaining at agent speed/);
  assert.match(section, /Andy Anderson &middot; KubeCon NA 2026, Salt Lake City &middot; 6 minutes/);
});

test("the privacy-enhanced player starts at the Hive discussion without autoplay", () => {
  const frames = [...section.matchAll(/<iframe\b[^>]*>/g)];
  assert.equal(frames.length, 2);
  const frame = frames[0][0];
  const url = new URL(attribute(frame, "src"));
  assert.equal(url.origin, "https://www.youtube-nocookie.com");
  assert.equal(url.pathname, `/embed/${VIDEO_ID}`);
  assert.equal(url.searchParams.get("start"), String(START_SECONDS));
  assert.equal(url.searchParams.get("autoplay"), null);
  assert.doesNotMatch(attribute(frame, "allow"), /\bautoplay\b/);
  assert.equal(attribute(frame, "loading"), "lazy");
  assert.equal(attribute(frame, "referrerpolicy"), "strict-origin-when-cross-origin");
  assert.match(attribute(frame, "title"), /Jorge Castro.*CI\/CD/);
  assert.equal(Number(attribute(frame, "width")) / Number(attribute(frame, "height")), 16 / 9);
  assert.match(frame, /\sallowfullscreen(?:\s|>)/);
  assert.match(html, /frame-src 'self' https:\/\/www\.youtube-nocookie\.com;/);
  const lightning = frames[1][0];
  const lightningUrl = new URL(attribute(lightning, "src"));
  assert.equal(lightningUrl.origin, "https://www.youtube-nocookie.com");
  assert.equal(lightningUrl.pathname, `/embed/${LIGHTNING_VIDEO_ID}`);
  assert.equal(lightningUrl.searchParams.get("start"), null);
  assert.equal(lightningUrl.searchParams.get("autoplay"), null);
  assert.match(lightning, /title="Andy Anderson: Maintaining at Agent Speed with Hive Commons"/);
  assert.equal(attribute(lightning, "loading"), "lazy");
  assert.equal(attribute(lightning, "referrerpolicy"), "strict-origin-when-cross-origin");
});

test("the player is sandboxed to what the YouTube embed needs and cannot navigate the page", () => {
  const frame = /<iframe\b[^>]*>/.exec(section)[0];
  const sandbox = attribute(frame, "sandbox").split(/\s+/).filter(Boolean).sort();
  assert.deepEqual(sandbox, [
    "allow-popups",
    "allow-popups-to-escape-sandbox",
    "allow-presentation",
    "allow-same-origin",
    "allow-scripts",
  ]);
  for (const token of sandbox) assert.doesNotMatch(token, /^allow-(top-navigation|forms|modals|downloads)/);
});

test("direct YouTube links offer the highlighted discussion and full talk", () => {
  const links = [...section.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/g)];
  const discussion = links.find(([tag]) => tag.includes("Watch the Hive discussion"));
  const full = links.find(([tag]) => tag.includes("Watch the full talk"));
  assert.ok(discussion);
  assert.ok(full);
  const discussionUrl = new URL(attribute(discussion[0], "href"));
  const fullUrl = new URL(attribute(full[0], "href"));
  for (const url of [discussionUrl, fullUrl]) {
    assert.equal(url.origin, "https://www.youtube.com");
    assert.equal(url.pathname, "/watch");
    assert.equal(url.searchParams.get("v"), VIDEO_ID);
  }
  assert.equal(discussionUrl.searchParams.get("t"), `${START_SECONDS}s`);
  assert.equal(fullUrl.searchParams.get("t"), null);
});

test("the Bluefin adopter links to the talk and its original GitHub link remains available", () => {
  assert.match(html, /<a href="#hive-in-practice"><img src="\/assets\/adopters\/projectbluefin\.png"/);
  assert.match(section, /<a href="https:\/\/github\.com\/projectbluefin">Project Bluefin<\/a>/);
});

test("What Hive does links the How Hive works video", () => {
  const hive = /<section\b[^>]*\bid="hive"[^>]*>[\s\S]*?<\/section>/.exec(html)?.[0];
  assert.ok(hive, "missing What Hive does section");
  const link = /<a\b[^>]*>Prefer to watch\? See how Hive works<\/a>/.exec(hive)?.[0];
  assert.ok(link, "missing How Hive works link");
  const url = new URL(attribute(link, "href"));
  assert.equal(url.origin, "https://www.youtube.com");
  assert.equal(url.pathname, "/watch");
  assert.equal(url.searchParams.get("v"), "uo1KGTyJJyU");
});

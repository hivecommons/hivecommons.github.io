#!/usr/bin/env node
// Registry gate: every tracked file must be covered by a page/asset gate or
// named literally in a scripts/*.test.mjs or scripts/check-*.sh. Unregistered
// files fail the run.
// Add a file (or a directory, with a trailing slash) to UNGATED_OK to exempt
// it (a reviewed diff, not silence).
// Usage: node --test scripts/artifact-registry.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

export const UNGATED_OK = new Set([
  "LICENSE",
  ".gitignore",
  // Screenshots attached to pull request descriptions; not served or linked.
  ".github/preview/",
]);

// Literal path prefixes/extensions covered by an existing gate.
const CLASSES = [
  { name: "page", match: (f) => f.endsWith(".html") },
  { name: "asset", match: (f) => f.startsWith("assets/") },
  { name: "script", match: (f) => f.startsWith("scripts/") },
];

// Directory-scoped gates: they enumerate a directory (readdirSync) instead of
// naming each file, so a literal-path search cannot see them. doc-paths.test.mjs
// walks the tree for every committed *.md (runbooks/*.md included), so a runbook
// is gated the moment it is committed — the registry's literal-path search cannot
// see that and flagged each new runbook as unregistered (#555).
export const DIR_GATES = {
  ".github/ISSUE_TEMPLATE/": "issue-forms.test.mjs",
  ".github/workflows/": "workflow-hardening.test.mjs",
  "runbooks/": "doc-paths.test.mjs",
};

// Files covered because a page references them (e.g. an icon <link>), not
// because a gate spells the path. Each names the gate that checks it.
export const REFERENCE_COVERED = {
  "apple-touch-icon.png": "page-images.test.mjs",
};

export function unregistered(files, gateTexts) {
  return files.filter((f) => {
    if (UNGATED_OK.has(f) || [...UNGATED_OK].some((e) => e.endsWith("/") && f.startsWith(e))) return false;
    if (CLASSES.some((c) => c.match(f))) return false;
    if (Object.keys(DIR_GATES).some((d) => f.startsWith(d))) return false;
    if (Object.hasOwn(REFERENCE_COVERED, f)) return false;
    return !gateTexts.some((t) => t.includes(f));
  });
}

test("artifact registry", () => {
  const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  const gateTexts = readdirSync(HERE)
    .filter((n) => /\.test\.mjs$/.test(n) || /^check-.*\.sh$/.test(n))
    .map((n) => readFileSync(join(HERE, n), "utf8"));
  const missing = unregistered(files, gateTexts);
  assert.deepEqual(missing, [], "unregistered artifacts: add a gate or an UNGATED_OK entry");
});

test("fixtures: classifier", () => {
  assert.deepEqual(unregistered(["a.html", "assets/x.png", "scripts/y.mjs", "LICENSE"], []), []);
  assert.deepEqual(unregistered(["new.yml", "OWNERS"], ["... OWNERS ..."]), ["new.yml"]);
});

test("fixtures: directory-scoped gates and reference-covered files", () => {
  assert.deepEqual(
    unregistered(
      [".github/ISSUE_TEMPLATE/config.yml", ".github/workflows/fossa.yml", "apple-touch-icon.png", "runbooks/a-new-runbook.md"],
      [],
    ),
    [],
  );
  // A sibling directory and a look-alike name are not covered.
  assert.deepEqual(
    unregistered([".github/other/a.png", ".github/workflows-old/x.yml", "other-apple-touch-icon.png", "runbooks-old/x.md"], []),
    [".github/other/a.png", ".github/workflows-old/x.yml", "other-apple-touch-icon.png", "runbooks-old/x.md"],
  );
  // A directory UNGATED_OK entry exempts its files, not look-alike siblings.
  assert.deepEqual(unregistered([".github/preview/a.png", ".github/preview-old/b.png"], []), [".github/preview-old/b.png"]);
  for (const gate of [...Object.values(DIR_GATES), ...Object.values(REFERENCE_COVERED)]) {
    assert.ok(readFileSync(join(HERE, gate), "utf8").length > 0, `${gate} exists`);
  }
});

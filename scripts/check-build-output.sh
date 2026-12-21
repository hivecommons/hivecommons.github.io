#!/usr/bin/env bash
# Gate over the real Jekyll build output: every artifact the site publishes must
# come out of `jekyll build` present and non-empty. The `build` job in
# .github/workflows/links.yml runs the same build GitHub Pages performs at
# deploy time (#428), but its own trailing assertions cover only two files, so
# for every other published artifact the unverified divergence between the
# static gates' hand-written model of Jekyll (pages-build.test.mjs) and the real
# one was exactly what shipped: a Jekyll or github-pages gem change, or a config
# construct, that silently skips or excludes a file — no build error, just a
# missing output — passed every pre-merge check and was caught only by the
# post-deploy availability probe up to 6 hours after merge, while the
# deploy-freshness check stayed green because the deployment itself succeeded
# (#464).
#
# The expected set is pinned to the committed tree: the content pages and root
# text assets are listed in ROOT_ARTIFACTS below (scripts/check-build-output.test.sh
# fails until a new content page joins that list), while every make-redirects.sh
# MAP page and every file under assets/ is derived from the tree, so a new
# shortcut or asset is covered without an edit here.
#
# Usage: scripts/check-build-output.sh [SITE_DIR]   (default: _site)
#        scripts/check-build-output.sh --list       (print the expected artifacts)
# Exits 1 naming each missing or empty artifact. Needs no network and no Jekyll:
# it only reads the build output it is pointed at.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

# Artifacts published at the site root, pinned to the committed tree the way
# html-pages.test.mjs pins its page list. check-build-output.test.sh's live pin
# fails when one of these is missing from the tree, or when a committed content
# page (a new top-level *.html or a new root directory's index.html) is not
# listed here, so the gate cannot silently stop covering a page.
ROOT_ARTIFACTS=(
  index.html               # homepage
  stories/index.html       # the stories page
  404.html                 # Pages serves this for every unknown path
  sitemap.xml              # listed by search engines
  robots.txt
  llms.txt                 # the machine-readable summary LLM crawlers fetch
  style.css                # every page's stylesheet
  .well-known/security.txt # published only via _config.yml include:
)

# Every shortcut-redirect page make-redirects.sh generates must be published
# (same MAP parse check-links.sh uses; the page itself is <path>/index.html).
mapfile -t map_pages < <(awk -F'[][]' '/^[[:space:]]*\[[^]]+\]="/ { print $2 }' make-redirects.sh 2>/dev/null)

expected_artifacts() {
  local rel path
  for rel in "${ROOT_ARTIFACTS[@]}"; do printf '%s\n' "$rel"; done
  for path in "${map_pages[@]}"; do printf '%s\n' "$path/index.html"; done
  [[ -d assets ]] && find assets -type f | sort
  return 0
}

if [[ "${1:-}" == "--list" ]]; then
  expected_artifacts
  exit 0
fi

SITE_DIR="${1:-_site}"

if [[ ! -d "$SITE_DIR" ]]; then
  echo "ERROR build output directory $SITE_DIR does not exist (run jekyll build first)"
  exit 1
fi

errors=0
checked=0

require() { # require REL_PATH — present and non-empty in the build output
  local rel="$1"
  checked=$((checked + 1))
  if [[ ! -f "$SITE_DIR/$rel" ]]; then
    echo "ERROR build output is missing $rel (the committed tree publishes it)"
    errors=$((errors + 1))
  elif [[ ! -s "$SITE_DIR/$rel" ]]; then
    echo "ERROR build output published $rel empty"
    errors=$((errors + 1))
  fi
}

while IFS= read -r rel; do
  require "$rel"
done < <(expected_artifacts)

if (( ${#map_pages[@]} == 0 )); then
  echo "ERROR no MAP entry found in make-redirects.sh — cannot require the shortcut redirect pages"
  errors=$((errors + 1))
fi

echo "Checked $checked published artifacts. Errors: $errors."
(( errors == 0 ))

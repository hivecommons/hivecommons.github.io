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
# MAP page, every file under assets/ and every file under agenda/ (the
# meeting-record archive: its index plus one dated notes page per meeting) is
# derived from the tree, so a new shortcut, asset or archived meeting is
# covered without an edit here.
#
# Presence is not content, though (#475): every other gate — the static page
# gates, the harness tests, even the real-browser viewport job's local server —
# reads the committed tree, while visitors get the bytes `jekyll build` emits.
# A Jekyll or github-pages gem change, a `_config.yml` construct or a page that
# grows front matter can transform an artifact — no build error, the artifact
# still present and non-empty — so the divergence would ship with every check
# green. The `--compare` mode closes that gap: every expected artifact must
# come out of the build byte-identical to the committed file.
#
# Usage: scripts/check-build-output.sh [SITE_DIR]        (default: _site)
#        scripts/check-build-output.sh --compare [SITE_DIR]
#        scripts/check-build-output.sh --list            (print the expected artifacts)
# Exits 1 naming each missing, empty or transformed artifact. Needs no network
# and no Jekyll: it only reads the build output it is pointed at.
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
  news/index.html          # the release-feed recency page
  news/feed.xml            # that page's Atom feed (#619)
  projects/index.html      # the project family catalog (#517)
  integrations/index.html  # the integration catalog (#517)
  accessibility/index.html # the accessibility statement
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

# Artifacts Jekyll legitimately transforms relative to the committed file, so
# they cannot be required byte-identical. Empty today: no published file opens
# with a `---` front matter block (pages-build.test.mjs enforces that) and no
# plugin runs, so the build copies every artifact through verbatim. An entry
# here is a deliberate, reviewed decision that the transformation is wanted —
# the alternative being silent drift between the bytes the gates test and the
# bytes visitors get (#475). The presence and non-empty checks still apply to
# allowlisted files; only the byte comparison is skipped.
TRANSFORMED_ALLOWLIST=()

allowed_transform() { # allowed_transform REL_PATH — true when REL_PATH is allowlisted
  local rel
  for rel in "${TRANSFORMED_ALLOWLIST[@]}"; do
    [[ "$rel" == "$1" ]] && return 0
  done
  return 1
}

expected_artifacts() {
  local rel path
  for rel in "${ROOT_ARTIFACTS[@]}"; do printf '%s\n' "$rel"; done
  for path in "${map_pages[@]}"; do printf '%s\n' "$path/index.html"; done
  [[ -d assets ]] && find assets -type f | sort
  [[ -d agenda ]] && find agenda -type f | sort
  return 0
}

if [[ "${1:-}" == "--list" ]]; then
  expected_artifacts
  exit 0
fi

MODE=presence
if [[ "${1:-}" == "--compare" ]]; then
  MODE=compare
  shift
fi

SITE_DIR="${1:-_site}"

if [[ ! -d "$SITE_DIR" ]]; then
  echo "ERROR build output directory $SITE_DIR does not exist (run jekyll build first)"
  exit 1
fi

errors=0
checked=0
compared=0
allowlisted=0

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

compare() { # compare REL_PATH — _site copy byte-identical to the committed file
  local rel="$1"
  if allowed_transform "$rel"; then
    allowlisted=$((allowlisted + 1))
    return
  fi
  compared=$((compared + 1))
  if [[ ! -f "$SITE_DIR/$rel" ]]; then
    echo "ERROR build output is missing $rel (the committed tree publishes it)"
    errors=$((errors + 1))
  elif [[ ! -f "$rel" ]]; then
    echo "ERROR committed tree has no $rel — the expected-artifact list is stale"
    errors=$((errors + 1))
  elif ! cmp -s -- "$rel" "$SITE_DIR/$rel"; then
    echo "ERROR build output $rel is not byte-identical to the committed file (Jekyll transformed it; if that is legitimate, add $rel to TRANSFORMED_ALLOWLIST in this gate)"
    errors=$((errors + 1))
  fi
}

while IFS= read -r rel; do
  if [[ "$MODE" == "compare" ]]; then
    compare "$rel"
  else
    require "$rel"
  fi
done < <(expected_artifacts)

if (( ${#map_pages[@]} == 0 )); then
  echo "ERROR no MAP entry found in make-redirects.sh — cannot require the shortcut redirect pages"
  errors=$((errors + 1))
fi

if [[ "$MODE" == "compare" ]]; then
  echo "Compared $compared published artifacts against the committed tree ($allowlisted allowlisted). Errors: $errors."
else
  echo "Checked $checked published artifacts. Errors: $errors."
fi
(( errors == 0 ))

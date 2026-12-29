#!/usr/bin/env bash
# Self-test for scripts/check-build-output.sh against throwaway fixture trees.
#
# Each case builds a tiny repository (a make-redirects.sh MAP, an assets/
# directory and a _site/ build output) under a temp dir, copies the gate next
# to it (the gate derives its tree root from its own location) and runs it —
# offline: no Jekyll, no network. The fixture tree and its _site/ output are
# seeded with the same bytes, so the --compare cases can flip one side and
# watch the gate name it: a byte-identical output passes, a transformed page
# and a stale expected-artifact entry (a file the committed tree no longer
# has, which presence mode alone cannot see) fail and are named, and an
# allowlisted transformation is skipped with the skip counted. The final live
# cases pin the gate's expected artifact list to this repository's actual
# tree, the way html-pages.test.mjs pins its page list, so a new content page
# fails this self-test until it joins the gate's ROOT_ARTIFACTS, and pin the
# gate's TRANSFORMED_ALLOWLIST empty, so extending it is a deliberate edit
# that must also update this pin. Usage: scripts/check-build-output.test.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GATE="$HERE/check-build-output.sh"
REPO="$(cd "$HERE/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

failures=0
passes=0

pass() { echo "  ok: $1"; ((passes++)); }
fail() { echo "  FAIL: $1"; ((failures++)); }

# new_tree NAME -> prints the fixture root; caller adds make-redirects.sh,
# assets/ files and _site/ output.
new_tree() {
  local root="$TMP/$1"
  mkdir -p "$root/scripts" "$root/_site"
  cp "$GATE" "$root/scripts/check-build-output.sh"
  printf '%s\n' "$root"
}

# write_pages DIR -> writes every content page and root text asset with the
# fixture's fixed bytes into DIR. Both the fixture source tree and its _site/
# output are seeded from it, so the two start byte-identical — exactly the
# invariant the real build must preserve — until a case changes one side.
write_pages() {
  mkdir -p "$1/stories" "$1/news" "$1/projects" "$1/integrations" "$1/accessibility" "$1/.well-known" "$1/tv" "$1/discord"
  echo '<p>home</p>'              > "$1/index.html"
  echo '<p>stories</p>'           > "$1/stories/index.html"
  echo '<p>news</p>'              > "$1/news/index.html"
  echo '<feed/>'                  > "$1/news/feed.xml"
  echo '<p>projects</p>'          > "$1/projects/index.html"
  echo '<p>integrations</p>'      > "$1/integrations/index.html"
  echo '<p>accessibility</p>'     > "$1/accessibility/index.html"
  echo '<p>not found</p>'         > "$1/404.html"
  echo '<urlset/>'                > "$1/sitemap.xml"
  echo 'User-agent: *'            > "$1/robots.txt"
  echo '# Hive Commons'           > "$1/llms.txt"
  echo 'body{}'                   > "$1/style.css"
  echo 'Contact: mailto:x@y.test' > "$1/.well-known/security.txt"
  echo '<meta refresh tv>'        > "$1/tv/index.html"
  echo '<meta refresh discord>'   > "$1/discord/index.html"
}

# seed_output TREE -> fills TREE/_site with every artifact the fixture tree
# publishes, so a case can delete, empty or rewrite the one it is testing.
seed_output() {
  local site="$1/_site"
  rm -rf "$site"
  write_pages "$site"
  mkdir -p "$site/assets/fonts"
  echo 'png'   > "$site/assets/logo.png"
  echo 'woff2' > "$site/assets/fonts/x.woff2"
}

# seed_tree TREE -> the fixture source tree the output above was copied from:
# the same pages and assets (through write_pages, so the bytes match _site/
# exactly) plus the MAP their shortcut pages are derived from.
seed_tree() {
  local root="$1"
  cat > "$root/make-redirects.sh" <<'SH'
declare -A MAP=(
  [tv]="https://youtube.com/@hivecommons|the YouTube channel"
  [discord]="https://discord.gg/kQbCKGySvp|the Discord"
)
SH
  mkdir -p "$root/assets/fonts"
  echo 'png'   > "$root/assets/logo.png"
  echo 'woff2' > "$root/assets/fonts/x.woff2"
  write_pages "$root"
}

run_gate() { # run_gate TREE [args...] -> sets OUT and RC
  local tree="$1"; shift
  OUT="$(cd "$tree" && bash scripts/check-build-output.sh "$@" 2>&1)"
  RC=$?
}

expect_rc() { # expect_rc WANT LABEL
  if [[ "$RC" == "$1" ]]; then pass "$2 (exit $RC)"; else fail "$2 (want exit $1, got $RC)"; printf '%s\n' "$OUT" | sed 's/^/    | /'; fi
}
expect_out() { # expect_out REGEX LABEL
  if grep -Eq -- "$1" <<<"$OUT"; then pass "$2"; else fail "$2 (no match for: $1)"; printf '%s\n' "$OUT" | sed 's/^/    | /'; fi
}
expect_no_out() { # expect_no_out REGEX LABEL
  if grep -Eq -- "$1" <<<"$OUT"; then fail "$2 (unexpected match for: $1)"; printf '%s\n' "$OUT" | sed 's/^/    | /'; else pass "$2"; fi
}

echo "case: a build output containing every published artifact passes"
root="$(new_tree complete)"
seed_tree "$root"
seed_output "$root"
run_gate "$root"
expect_rc 0 "complete output passes"
expect_out 'Checked 17 published artifacts\. Errors: 0\.' "all seventeen artifacts counted"

echo "case: a missing content page is reported"
root="$(new_tree missing-page)"
seed_tree "$root"
seed_output "$root"
rm "$root/_site/stories/index.html"
run_gate "$root"
expect_rc 1 "missing content page fails"
expect_out 'ERROR build output is missing stories/index\.html' "names the dropped page"
expect_out 'Errors: 1\.' "only the dropped page counted"

echo "case: an artifact the build published empty is reported"
root="$(new_tree empty-file)"
seed_tree "$root"
seed_output "$root"
: > "$root/_site/style.css"
run_gate "$root"
expect_rc 1 "empty artifact fails"
expect_out 'ERROR build output published style\.css empty' "names the empty artifact"
expect_no_out 'missing style\.css' "an empty file is not also reported missing"

echo "case: a missing shortcut-redirect page is reported"
root="$(new_tree missing-map-page)"
seed_tree "$root"
seed_output "$root"
rm "$root/_site/tv/index.html"
run_gate "$root"
expect_rc 1 "missing MAP page fails"
expect_out 'ERROR build output is missing tv/index\.html' "names the dropped shortcut"

echo "case: a missing asset is reported, at any depth under assets/"
root="$(new_tree missing-asset)"
seed_tree "$root"
seed_output "$root"
rm "$root/_site/assets/fonts/x.woff2"
run_gate "$root"
expect_rc 1 "missing asset fails"
expect_out 'ERROR build output is missing assets/fonts/x\.woff2' "names the dropped asset with its path"

echo "case: the include:-listed .well-known/security.txt is required too"
root="$(new_tree missing-security)"
seed_tree "$root"
seed_output "$root"
rm "$root/_site/.well-known/security.txt"
run_gate "$root"
expect_rc 1 "missing security.txt fails"
expect_out 'ERROR build output is missing \.well-known/security\.txt' "names the dot-directory file"

echo "case: a missing build output directory fails closed, not with a wall of per-file errors"
root="$(new_tree no-site)"
seed_tree "$root"
rm -rf "$root/_site"
run_gate "$root" "$TMP/no-such-site"
expect_rc 1 "absent build output fails"
expect_out "build output directory .*no-such-site does not exist \(run jekyll build first\)" "explains the build never ran"

echo "case: a tree whose make-redirects.sh cannot be read reports that, not zero shortcuts silently"
root="$(new_tree no-map)"
rm -f "$root/make-redirects.sh"
seed_output "$root"
run_gate "$root"
expect_rc 1 "unreadable MAP fails"
expect_out 'no MAP entry found in make-redirects\.sh' "explains the redirect pages could not be required"

echo "case: a build output byte-identical to the committed tree passes --compare"
root="$(new_tree identical)"
seed_tree "$root"
seed_output "$root"
run_gate "$root" --compare
expect_rc 0 "identical output passes --compare"
expect_out 'Compared 17 published artifacts against the committed tree \(0 allowlisted\)\. Errors: 0\.' "all seventeen artifacts compared"

echo "case: a page the build transformed fails --compare and is named"
root="$(new_tree transformed)"
seed_tree "$root"
seed_output "$root"
printf '<p>rewritten by liquid</p>\n' > "$root/_site/index.html"
run_gate "$root" --compare
expect_rc 1 "transformed page fails --compare"
expect_out 'ERROR build output index\.html is not byte-identical to the committed file' "names the transformed page"
expect_out 'Errors: 1\.' "only the transformed page counted"

echo "case: an artifact missing from _site fails --compare too, not only presence mode"
root="$(new_tree compare-missing)"
seed_tree "$root"
seed_output "$root"
rm "$root/_site/stories/index.html"
run_gate "$root" --compare
expect_rc 1 "missing artifact fails --compare"
expect_out 'ERROR build output is missing stories/index\.html' "names the dropped page"

echo "case: an expected artifact with no committed source fails --compare — a stale list presence mode cannot see"
root="$(new_tree stale-list)"
seed_tree "$root"
seed_output "$root"
rm "$root/robots.txt"
run_gate "$root"
expect_rc 0 "presence mode alone passes — it never reads the committed file"
run_gate "$root" --compare
expect_rc 1 "stale expected-artifact entry fails --compare"
expect_out 'ERROR committed tree has no robots\.txt — the expected-artifact list is stale' "names the stale list entry"

echo "case: an allowlisted transformation is skipped by --compare, and the skip is counted"
root="$(new_tree allowlist)"
seed_tree "$root"
seed_output "$root"
echo '/* rewritten by a future legitimate transformation */' > "$root/_site/style.css"
# The allowlist lives in the gate itself (#475): a fixture opts style.css in by
# editing the copy under test, the way a real repository edit would.
sed -i 's/^TRANSFORMED_ALLOWLIST=(/TRANSFORMED_ALLOWLIST=(\n  style.css/' "$root/scripts/check-build-output.sh"
run_gate "$root" --compare
expect_rc 0 "allowlisted transformation passes --compare"
expect_out 'Compared 16 published artifacts against the committed tree \(1 allowlisted\)\. Errors: 0\.' "the skip is counted, not silent"
expect_no_out 'style\.css is not byte-identical' "the allowlisted artifact is not reported"

echo "case: --list prints exactly the expected artifacts"
root="$(new_tree list)"
seed_tree "$root"
seed_output "$root"
OUT="$(cd "$root" && bash scripts/check-build-output.sh --list)"
RC=$?
expect_rc 0 "--list exits 0 without a build"
for rel in index.html stories/index.html accessibility/index.html 404.html sitemap.xml robots.txt \
           llms.txt style.css .well-known/security.txt \
           tv/index.html discord/index.html \
           assets/logo.png assets/fonts/x.woff2; do
  if grep -qx "$rel" <<<"$OUT"; then pass "--list names $rel"; else fail "--list names $rel"; fi
done
if [[ "$(grep -c . <<<"$OUT")" -eq 17 ]]; then pass "--list names exactly seventeen artifacts"; else fail "--list names exactly seventeen artifacts (got $(grep -c . <<<"$OUT"))"; printf '%s\n' "$OUT" | sed 's/^/    | /'; fi

echo "case: the result does not depend on the caller's cwd"
root="$(new_tree other-cwd)"
seed_tree "$root"
seed_output "$root"
rm "$root/_site/404.html"
OUT="$(cd "$TMP" && bash "$root/scripts/check-build-output.sh" "$root/_site" 2>&1)"
RC=$?
expect_rc 1 "dropped 404.html still fails when run from another directory"
expect_out 'missing 404\.html' "the output is read through an absolute path"

echo "case: the expected-artifact list is pinned to this repository's tree"
OUT="$(cd "$REPO" && bash scripts/check-build-output.sh --list)"
RC=$?
expect_rc 0 "the live tree lists its artifacts"
for rel in index.html stories/index.html accessibility/index.html 404.html sitemap.xml robots.txt \
           llms.txt style.css .well-known/security.txt; do
  if grep -qx "$rel" <<<"$OUT"; then pass "root artifact $rel is asserted"; else fail "root artifact $rel is asserted"; fi
done
for f in "$REPO"/*.html; do
  base="$(basename "$f")"
  if grep -qx "$base" <<<"$OUT"; then pass "committed top-level page $base is asserted"; else fail "committed top-level page $base is not asserted — add it to the gate's ROOT_ARTIFACTS"; fi
done
for d in "$REPO"/*/; do
  name="$(basename "$d")"
  if [[ -f "$d/index.html" ]]; then
    if grep -qx "$name/index.html" <<<"$OUT"; then pass "root directory page $name/index.html is asserted"; else fail "root directory page $name/index.html is not asserted — a MAP entry or ROOT_ARTIFACTS entry must cover it"; fi
  fi
done
map_count="$(grep -cE '^[[:space:]]*\[[^]]+\]="' "$REPO/make-redirects.sh")"
asset_count="$(find "$REPO/assets" -type f | wc -l)"
agenda_count="$(find "$REPO/agenda" -type f | wc -l)"
root_artifacts=13
listed="$(grep -c . <<<"$OUT")"
if (( listed == root_artifacts + map_count + asset_count + agenda_count )); then
  pass "list size $listed matches 13 root artifacts + $map_count MAP pages + $asset_count assets + $agenda_count agenda pages"
else
  fail "list size $listed does not match 13 root artifacts + $map_count MAP pages + $asset_count assets + $agenda_count agenda pages"
  printf '%s\n' "$OUT" | sed 's/^/    | /'
fi

echo "case: the live gate's TRANSFORMED_ALLOWLIST is pinned empty, so extending it is a deliberate edit"
if grep -qx 'TRANSFORMED_ALLOWLIST=()' "$GATE"; then
  pass "TRANSFORMED_ALLOWLIST is empty — --compare covers every published artifact"
else
  fail "TRANSFORMED_ALLOWLIST is not the empty one-line declaration; when extending it is deliberate, update this pin in the same PR"
fi

echo
echo "check-build-output self-test: $passes passed, $failures failed"
(( failures == 0 ))

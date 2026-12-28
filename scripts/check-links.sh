#!/usr/bin/env bash
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
WORK_DIR="$ROOT/.linkcheck-work"
USER_AGENT="hivecommons-link-checker/1.0 (+https://hivecommons.dev)"
# Seconds allowed per external URL. A large uncached docs.hivecommons.dev page
# has taken 18s to answer (#606), so keep this well above that.
EXTERNAL_TIMEOUT=45
EXTERNAL_WARN=0

if [[ "${1:-}" == "--external-warn" ]]; then
  EXTERNAL_WARN=1
fi

rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR/bodies"
trap 'rm -rf "$WORK_DIR"' EXIT

SOFT_404_RE="Page Not Found|>404<|doesn't exist or has moved"

# Path prefixes served on hivecommons.dev by sibling GitHub Pages *project* repos
# (an org user-site's custom domain also fronts the org's project sites). They have
# no file in this tree, so they are probed live like an external link instead.
# Each entry's trailing comment names the sibling owner/repo that serves the prefix;
# scripts/deploy-freshness.mjs --siblings parses it to check that repo's Pages
# deployment stays current, so a new prefix must carry one.
PROJECT_SITES=(
  /software-factory/   # hivecommons/software-factory
  /benchmarks/         # hivecommons/benchmarks
)

is_project_site_path() {
  local path="${1%%\?*}"
  path="${path%%#*}"
  local prefix
  for prefix in "${PROJECT_SITES[@]}"; do
    [[ "$path" == "$prefix"* ]] && return 0
  done
  return 1
}

html_file_for_path() {
  local raw="${1%%\?*}"
  raw="${raw%/}"
  raw="${raw#/}"
  if [[ -z "$raw" ]]; then
    printf '%s\n' "$ROOT/index.html"
    return
  fi
  if [[ -f "$ROOT/$raw" ]]; then
    printf '%s\n' "$ROOT/$raw"
  elif [[ -f "$ROOT/$raw/index.html" ]]; then
    printf '%s\n' "$ROOT/$raw/index.html"
  elif [[ -f "$ROOT/$raw.html" ]]; then
    printf '%s\n' "$ROOT/$raw.html"
  else
    printf '%s\n' "$ROOT/$raw"
  fi
}

has_id() {
  local file="$1"
  local id="$2"
  [[ -f "$file" ]] || return 1
  local esc
  esc="$(printf '%s' "$id" | sed 's/[][\.*^$+?(){}|\/]/\\&/g')"
  # id= on any element; name= only on an <a ...> tag (same line), both on an attribute boundary.
  grep -Eq "(^|[[:space:]<])id=[\"']${esc}[\"']|<a[[:space:]]([^>]*[[:space:]])?name=[\"']${esc}[\"']" "$file"
}

is_site_url() {
  [[ "$1" =~ ^https?://hivecommons\.dev(/|$) ]]
}

# The www hostname is retired (#566): the apex is the site's only supported
# address, and a www URL no longer reaches the site.
is_retired_www_url() {
  [[ "$1" =~ ^https?://www\.hivecommons\.dev(/|:|$) ]]
}

normalize_internal_path() {
  local url="$1"
  if is_site_url "$url"; then
    url="${url#http://hivecommons.dev}"
    url="${url#https://hivecommons.dev}"
  fi
  printf '%s\n' "$url"
}

# Resolve REL (no query/anchor) against the site-relative directory BASE and
# print a root-relative path. Fails if ".." would climb above the site root.
resolve_relative_path() {
  local base="$1" rel="$2" seg
  local -a out=() parts=()
  if [[ "$rel" == /* ]]; then
    base=""
  fi
  IFS='/' read -r -a parts <<< "$base/$rel"
  for seg in "${parts[@]}"; do
    case "$seg" in
      ""|.) ;;
      ..)
        (( ${#out[@]} > 0 )) || return 1
        unset 'out[${#out[@]}-1]'
        ;;
      *) out+=("$seg") ;;
    esac
  done
  local IFS=/
  printf '/%s' "${out[*]}"
  [[ "$rel" == */ ]] && printf '/'
  printf '\n'
}

# check_internal SOURCE DISPLAY_URL ROOT_RELATIVE_URL[#anchor]
check_internal() {
  local source="$1" url="$2" local_url="$3"
  local path_part="${local_url%%#*}" anchor="" target
  if [[ "$local_url" == *#* ]]; then
    anchor="${local_url#*#}"
  fi
  target="$(html_file_for_path "$path_part")"
  if [[ ! -f "$target" ]]; then
    echo "ERROR internal target missing: $source -> $url"
    ((internal_errors++))
    return
  fi
  # A Markdown target's #fragment names a GitHub heading slug, not an HTML id;
  # page-meta.test.mjs owns those. Only the target's existence is checked here.
  if [[ -n "$anchor" && "$target" != *.md ]] && ! has_id "$target" "$anchor"; then
    echo "ERROR internal anchor missing: $source -> $url"
    ((internal_errors++))
  fi
}

# Decode the common HTML entities; &amp; goes last so &amp;lt; yields &lt;.
html_unescape() {
  sed -e 's/&lt;/</g' -e 's/&gt;/>/g' -e 's/&quot;/"/g' -e "s/&#39;/'/g" -e "s/&apos;/'/g" -e 's/&amp;/\&/g'
}

extract_html_links() {
  local file="$1"
  grep -Eoi "(^|[[:space:]])(href|src)[[:space:]]*=[[:space:]]*(\"[^\"]+\"|'[^']+'|[^[:space:]\"'>]+)" "$file" |
    sed -E -e 's/^[^=]+=[[:space:]]*//' -e 's/^"(.*)"$/\1/' -e "s/^'(.*)'\$/\\1/" |
    html_unescape |
    awk -v file="$file" '{ print file "\t" $0 }'

  grep -Eoi '<meta[^>]+http-equiv[[:space:]]*=[[:space:]]*"refresh"[^>]*>' "$file" |
    sed -En 's/.*content[[:space:]]*=[[:space:]]*"[^"]*[Uu][Rr][Ll][[:space:]]*=[[:space:]]*([^"]+).*/\1/p' |
    sed -E 's/[[:space:]]+$//' |
    html_unescape |
    awk -v file="$file" '{ print file "\t" $0 }'

  grep -Eoi '<meta[^>]+(property|name)[[:space:]]*=[[:space:]]*["'"'"']?(og:image|og:url|twitter:image)(["'"'"']|[[:space:]/>])[^>]*>' "$file" |
    sed -En "s/.*[[:space:]]content[[:space:]]*=[[:space:]]*(\"([^\"]+)\"|'([^']+)'|([^[:space:]\"'>]+)).*/\\2\\3\\4/p" |
    html_unescape |
    awk -v file="$file" '{ print file "\t" $0 }'

  # No html_unescape here: JSON-LD escapes with \uXXXX, not HTML entities.
  # One output line per block, so a page with several ld+json blocks keeps them all.
  awk '/application\/ld\+json/{f=1; buf=""} f{buf=buf $0 " "} f&&/<\/script>/{f=0; print buf}' "$file" |
    sed -E 's#^.*<script[^>]*application/ld\+json[^>]*>##; s#</script>.*$##' |
    grep -oE '"(url|logo|codeRepository|sameAs|license)":[[:space:]]*(\[[^]]*\]|"[^"]+")' |
    grep -oE 'https?://[^"]+' |
    awk -v file="$file" '{ print file "\t" $0 }'
}

extract_redirect_targets() {
  local redirects="$ROOT/make-redirects.sh"
  [[ -f "$redirects" ]] || return 0
  awk -F'"' '/^[[:space:]]*\[[^]]+\]="/ { split($2, parts, "|"); print "make-redirects.sh\t" parts[1] }' "$redirects"
}

# RFC 9116 §2.5: the values of these security.txt fields are URIs. Comment
# lines (#) and non-URI fields (Expires, Preferred-Languages) are left alone.
extract_security_txt_uris() {
  local file=".well-known/security.txt"
  [[ -f "$ROOT/$file" ]] || return 0
  grep -Ei '^(Contact|Canonical|Policy|Acknowledgments|Hiring):' "$ROOT/$file" |
    sed -E -e 's/^[^:]+:[[:space:]]*//' -e 's/[[:space:]]+$//' |
    awk -v file="$file" 'NF { print file "\t" $0 }'
}

# llms.txt is the machine-readable summary LLM crawlers fetch instead of the page,
# and its links rot like any other; page-meta.test.mjs only resolves its
# site-origin URLs against the tree statically.
extract_llms_txt_urls() {
  local file="llms.txt"
  [[ -f "$ROOT/$file" ]] || return 0
  grep -oE 'https?://[^][:space:]<>"'"'"')]+' "$ROOT/$file" |
    sed -E 's/[.,;:]+$//' |
    awk -v file="$file" 'NF { print file "\t" $0 }'
}

# Markdown prose (README, CONTRIBUTING, runbooks, the .github templates) is the
# repo's largest link-bearing surface GitHub renders, and no extractor above
# reads it: a URL there could rot with every check green. Pull [label](url)
# targets, <angle-bracket> autolinks and bare autolinks, skipping fenced code
# blocks and inline code spans first so examples and placeholders
# (`http://localhost:8000/`, `https://hivecommons.dev/<redirect>/`) never
# produce junk entries. A #fragment on Markdown names a GitHub heading slug,
# not an HTML id attribute; page-meta.test.mjs slugs headings the way GitHub
# does and owns those anchors. The path half of a relative Markdown link is
# still resolved against the tree like any internal link.
extract_markdown_urls() {
  local file="$1"
  awk '
    /^[[:space:]]*(```|~~~)/ { infence = !infence; next }
    infence { next }
    { gsub(/`[^`]*`/, " "); print }
  ' "$file" |
    grep -oE '\]\([^)[:space:]]+\)|<https?://[^>[:space:]]+>|https?://[^[:space:]<>]+' |
    sed -E -e 's/^\]\(//; s/\)$//' -e 's/^<//; s/>$//' -e 's/[.,;:)]+$//' |
    awk -v file="$file" 'NF { print file "\t" $0 }'
}

{
  find "$ROOT" -name '*.html' -not -path "$WORK_DIR/*" -print | sort |
    while IFS= read -r file; do
      rel="${file#"$ROOT"/}"
      extract_html_links "$rel"
    done
  # Every committed *.md file, with the same skips doc-paths.test.mjs uses for
  # "every committed *.md": node_modules appears only after `npm ci` for the
  # viewport gate and ships third-party packaged READMEs; .git and the work dir
  # are not repo content.
  find "$ROOT" -name '*.md' -not -path "$WORK_DIR/*" -not -path "$ROOT/.git/*" \
    -not -path "$ROOT/node_modules/*" -print | sort |
    while IFS= read -r file; do
      rel="${file#"$ROOT"/}"
      extract_markdown_urls "$rel"
    done
  extract_redirect_targets
  extract_security_txt_uris
  extract_llms_txt_urls
} > "$WORK_DIR/links.tsv"

sort -u "$WORK_DIR/links.tsv" > "$WORK_DIR/links.dedup.tsv"

if [[ ! -s "$WORK_DIR/links.dedup.tsv" ]]; then
  echo "ERROR no links found under $ROOT; refusing to pass without checking anything"
  exit 1
fi

internal_errors=0
external_errors=0
checked=0

while IFS=$'\t' read -r source url; do
  [[ -n "${url:-}" ]] || continue
  [[ "$url" =~ ^(mailto:|tel:|javascript:) ]] && continue
  ((checked++))

  if [[ "$url" == \#* ]]; then
    id="${url#\#}"
    # On Markdown prose a same-document #fragment names a GitHub heading slug,
    # not an HTML id; page-meta.test.mjs owns those. The link is still counted.
    if [[ "$source" != *.md ]] && ! has_id "$ROOT/$source" "$id"; then
      echo "ERROR internal anchor missing: $source -> $url"
      ((internal_errors++))
    fi
    continue
  fi

  if [[ "$url" == //* ]]; then
    url="https:$url"
  fi

  if is_retired_www_url "$url"; then
    echo "ERROR retired www host: $source -> $url (the www hostname is retired; link https://hivecommons.dev/ instead, #566)"
    ((internal_errors++))
    continue
  fi

  if [[ "$url" == /* ]] || is_site_url "$url"; then
    local_path="$(normalize_internal_path "$url")"
    if is_project_site_path "$local_path"; then
      url="https://hivecommons.dev${local_path}"
    else
      check_internal "$source" "$url" "$local_path"
      continue
    fi
  fi

  if [[ ! "$url" =~ ^[a-zA-Z][a-zA-Z0-9+.-]*: ]]; then
    rel_path="${url%%\#*}"
    rel_anchor=""
    if [[ "$url" == *#* ]]; then
      rel_anchor="${url#*#}"
    fi
    rel_path="${rel_path%%\?*}"
    if [[ -z "$rel_path" ]]; then
      resolved="/$source"
    else
      resolved="$(resolve_relative_path "$(dirname "$source")" "$rel_path")" || resolved=""
    fi
    if [[ -z "$resolved" ]]; then
      echo "ERROR internal target missing: $source -> $url"
      ((internal_errors++))
    else
      check_internal "$source" "$url" "${resolved}${rel_anchor:+#$rel_anchor}"
    fi
    continue
  fi

  if [[ "$url" =~ ^https?:// ]]; then
    if [[ "$url" == "https://fonts.googleapis.com" || "$url" == "https://fonts.gstatic.com" ]]; then
      continue
    fi
    body="$WORK_DIR/bodies/$(printf '%s' "$url" | shasum | awk '{print $1}')"
    result="$(curl -sL --max-time "$EXTERNAL_TIMEOUT" -A "$USER_AGENT" -o "$body" -w '%{http_code} %{url_effective}' "$url" 2>/dev/null)"
    status=$?
    code="${result%% *}"
    effective="${result#* }"
    # curl writes the -w line even when it fails, so replace the URL it echoed
    # with the exit status: 28 is a timeout, 6 is DNS, 7 is a refused connection.
    if (( status != 0 )); then
      code="${code:-000}"
      effective="curl_failed exit $status"
    fi
    soft=0
    # curl creates no body file when it gets no response.
    if [[ -f "$body" ]] && grep -Eq "$SOFT_404_RE" "$body"; then
      soft=1
    fi
    if [[ "$code" == "000" || "$code" == "404" || "$code" == "410" || "$code" =~ ^5 || "$soft" == "1" ]]; then
      level="WARN"
      ((external_errors++))
      if [[ "$EXTERNAL_WARN" == "0" ]]; then
        level="ERROR"
      fi
      if [[ "$soft" == "1" ]]; then
        echo "$level external soft-404: $source -> $url ($code $effective)"
      else
        echo "$level external broken: $source -> $url ($code $effective)"
      fi
    fi
    continue
  fi

  echo "WARN unsupported URL: $source -> $url"
done < "$WORK_DIR/links.dedup.tsv"

echo "Checked $checked unique links. Internal errors: $internal_errors. External failures: $external_errors."

if (( internal_errors > 0 )); then
  exit 1
fi
if (( external_errors > 0 && EXTERNAL_WARN == 0 )); then
  exit 1
fi

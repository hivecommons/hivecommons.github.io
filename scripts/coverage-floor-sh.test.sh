#!/usr/bin/env bash
# Branch-coverage floor over the shell CI helpers. The V8 floor
# (scripts/coverage-floor.test.mjs) closes "a branch added to a helper runs
# under the suite the moment any page hits it — and nothing fails when no test
# asserts what that branch decides" for scripts/*.mjs by reading block
# coverage; V8 cannot see bash, so the shell helpers the CI gates depend on —
# scripts/check-links.sh, scripts/check-redirects.sh and
# scripts/check-build-output.sh — sat outside every floor by construction: a
# branch added to one of them executed only when a fixture happened to reach
# it, and shellcheck (a linter) reports an unexecuted branch to nobody.
#
# This gate is the bash analog, in the floor's own zero-dependency style. It
# re-runs each helper's own self-test with line tracing on — SHELLOPTS carries
# xtrace to every child bash, PS4 stamps each record with
# ${BASH_SOURCE}:${LINENO}, BASH_XTRACEFD points the trace at a temp file, so
# nothing a fixture captures on stdout or stderr changes — then reads back the
# set of helper lines the fixtures executed (a fixture runs a byte-for-byte
# copy of the gate, so a copied path's line numbers are the helper's own) and
# fails naming each branch-taking line no trace hit: file, line and the quoted
# source, so the fix is a fixture rather than arithmetic.
#
# A decision line is witnessed by its own trace record: bash traces the
# condition of an if/elif, the word of a case, the test of a while/until and
# the list of a for as that line runs. An `else` line never appears in a trace
# on its own, so it counts as hit when any line of its arm ran; the arm's end
# is found with the lexical if/case stack (these helpers are one statement per
# line, the style shellcheck keeps them to). Function-definition lines and
# `&&`/`||` arm choice are outside what a line trace can witness and stay the
# self-tests' own fixtures' business.
#
# One construct bash itself misattributes: $LINENO inside a multi-line $(...)
# or <(...) body is reported relative to the enclosing command, not the file,
# so such a span's records cannot be trusted for any line. The floor refuses
# a helper that carries one (unattributable_spans below) — the body belongs
# in a named function, whose definition lines attribute correctly however it
# is called.
#
# Branch lines the fixtures do not reach yet are ratcheted per helper through
# BRANCH_BASELINE: an entry may only be lowered (and is deleted at zero),
# a helper without an entry must be fully asserted, and a stale entry fails —
# the same rule TEST_HELPER_BASELINE applies to the .mjs gates. Each rule has
# a fixture self-test. Needs no network and no Node.
# Usage: scripts/coverage-floor-sh.test.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

failures=0
passes=0

pass() { echo "  ok: $1"; ((passes++)); }
fail() { echo "  FAIL: $1"; ((failures++)); }

# --- ratchet -----------------------------------------------------------------

# Unasserted branch lines the self-test fixtures do not reach yet, per helper:
# at most this many findings per entry. Lower an entry when a fixture asserts
# one more branch; delete it at zero; never raise one. The floor landed with
# every branch line of all three helpers already asserted by their self-test
# fixtures, so the array starts empty — an entry appears only when a branch is
# added ahead of its fixture, and the same rule TEST_HELPER_BASELINE applies
# to the .mjs gates keeps it shrinking from there.
declare -A BRANCH_BASELINE=()

# --- analysis ----------------------------------------------------------------

# branch_records FILE — one record per branch-taking line of a shell script:
# `KIND LINENO END` where KIND is the decision keyword bash traces
# (if/elif/case/while/until/for) and END is 0, or, for an `else` line, the
# line of the elif/fi that closes its arm (the arm's body is the lines
# between: an else line itself never appears in a trace). The lexical
# if/case stack assumes the one-statement-per-line style shellcheck keeps
# these helpers to.
branch_records() {
  awk '
    function emit(kind, line, end) { printf "%s %d %d\n", kind, line, end }
    {
      s = $0
      sub(/^[ \t]+/, "", s)
      if (s ~ /^if([ \t;]|$)/)            { stack[++depth] = "if"; else_line[depth] = 0; emit("if", NR, 0) }
      else if (s ~ /^elif([ \t;]|$)/)     {
        if (stack[depth] == "if" && else_line[depth])
          emit("else", else_line[depth], NR)
        emit("elif", NR, 0)
      }
      else if (s ~ /^else([ \t;]|$)/)     { if (stack[depth] == "if") else_line[depth] = NR }
      else if (s ~ /^fi([ \t;]|$)/)       {
        if (stack[depth] == "if" && else_line[depth])
          emit("else", else_line[depth], NR)
        if (stack[depth] == "if") depth--
      }
      else if (s ~ /^case([ \t;]|$)/)     { stack[++depth] = "case"; emit("case", NR, 0) }
      else if (s ~ /^esac([ \t;]|$)/)     { if (stack[depth] == "case") depth-- }
      else if (s ~ /^while([ \t;]|$)/)    { emit("while", NR, 0) }
      else if (s ~ /^until([ \t;]|$)/)    { emit("until", NR, 0) }
      else if (s ~ /^for([ \t;]|$)/)      { emit("for", NR, 0) }
    }
  ' "$1"
}

# unattributable_spans FILE — the opening line number of every multi-line
# command or process substitution whose body bash would report $LINENO for
# relative to the enclosing command: a line that opens more $( / <( / >(
# groups than it closes. A group opened and closed on one line attributes
# fine (its records land on that line's own number).
unattributable_spans() {
  awk '
    {
      openers = 0
      tmp = $0
      while (match(tmp, /(\$\(|<\(|>\()/)) { openers++; tmp = substr(tmp, RSTART + 2) }
      closers = 0
      tmp = $0
      while (index(tmp, ")") > 0) { closers++; tmp = substr(tmp, index(tmp, ")") + 1) }
      if (openers > closers) print NR
    }
  ' "$1"
}

# run_traced TRACE_FILE CMD... — run CMD with every bash under it tracing its
# executed lines into TRACE_FILE, and return CMD's exit status. fd 3 carries
# the trace so nothing a test captures on stdout or stderr changes.
run_traced() {
  local trace="$1"; shift
  (
    export PS4='+${BASH_SOURCE}:${LINENO}: '
    exec 3>>"$trace"
    export BASH_XTRACEFD=3
    export SHELLOPTS
    set -x
    "$@"
  )
}

# executed_helper_lines TRACE HELPER — every line of scripts/HELPER a traced
# run executed, one per line, ascending. Fixture copies count: each self-test
# copies the gate next to its fixture site byte-for-byte before running it, so
# whatever path the copy ran under, its line numbers are the helper's own.
executed_helper_lines() {
  grep -E "^[+]*([^:/]*\/)?scripts/$2:[0-9]+: " "$1" |
    sed -E "s|^[+]*([^:/]*/)?scripts/$2:([0-9]+):.*|\2|" |
    sort -nu
}

# uncovered_branches HELPER EXECUTED — one `LINENO KIND` line per branch-taking
# line of HELPER no executed line hit. EXECUTED carries one executed line
# number per line. A keyword line is hit when the trace recorded that line; an
# else line when any executed line falls inside its arm.
uncovered_branches() {
  local helper="$1" executed="$2"
  {
    branch_records "$helper" | awk '{ print "B", $0 }'
    awk '{ print "E", $1 }' "$executed"
  } | awk '
    $1 == "E" { exec[exec_n++] = $2; next }
    $1 == "B" { n++; kind[n] = $2; line[n] = $3 + 0; end[n] = $4 + 0; next }
    END {
      for (i = 1; i <= n; i++) {
        hit = 0
        if (kind[i] == "else") {
          for (j = 0; j < exec_n; j++)
            if (exec[j] > line[i] && exec[j] < end[i]) { hit = 1; break }
        } else {
          for (j = 0; j < exec_n; j++)
            if (exec[j] == line[i]) { hit = 1; break }
        }
        if (!hit) printf "%d %s\n", line[i], kind[i]
      }
    }
  '
}

# ratchet_problems FOUND BASELINE_ENTRY... — FOUND carries one `path count`
# line per shell helper under scripts/; each BASELINE_ENTRY is `path=count`.
# Mirrors ratchetProblems in coverage-floor.test.mjs: a helper may carry at
# most its baseline's unasserted branch lines, must lower its entry as
# fixtures assert them, a stale entry fails, and an entry at zero must be
# deleted.
ratchet_problems() {
  local found="$1"; shift
  local -A baseline=() seen=()
  local entry path count allowed
  for entry in "$@"; do
    path="${entry%%=*}"
    count="${entry#*=}"
    baseline["$path"]="$count"
    if [[ "$count" == "0" ]]; then
      echo "$path: BRANCH_BASELINE entry is 0 — delete the entry"
    fi
  done
  while read -r path count; do
    [[ -n "${path:-}" ]] || continue
    seen["$path"]=1
    allowed="${baseline[$path]-0}"
    if (( count > allowed )); then
      echo "$path: $count unasserted branch lines, baseline allows $allowed"
    elif (( count < allowed )); then
      if (( count == 0 )); then
        echo "$path: 0 unasserted branch lines left, baseline allows $allowed — lower BRANCH_BASELINE to nothing (delete the entry)"
      else
        echo "$path: $count unasserted branch lines left, baseline allows $allowed — lower BRANCH_BASELINE to $count"
      fi
    fi
  done < "$found"
  for path in "${!baseline[@]}"; do
    [[ -n "${seen[$path]-}" ]] || echo "$path: in BRANCH_BASELINE but not a shell helper under scripts/ — delete the entry"
  done
}

# --- fixture self-tests --------------------------------------------------------

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# A tiny helper plus the self-test shape the real ones use: the gate is copied
# into a fixture root and run from there, so line attribution has to survive
# the copy. tiny.sh's branches: an if/else, a case with two arms, a while.
tiny_helper() { # DIR
  mkdir -p "$1/scripts"
  cat > "$1/scripts/tiny.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
if [[ "${1:-}" == "hit" ]]; then
  echo "then arm"
else
  echo "else arm"
fi
case "${1:-}" in
  hit) echo "case arm hit" ;;
  *) echo "case arm other" ;;
esac
n=0
while (( n < 1 )); do
  echo "loop body"
  ((n++))
done
SH
  cat > "$1/run.sh" <<SH
#!/usr/bin/env bash
cd "$1" && bash scripts/tiny.sh "\$1"
SH
  chmod +x "$1/run.sh"
}

echo "case: a traced run reports the executed lines of a copied helper, both relative and absolute"
tiny_helper "$TMP/rel"
trace="$TMP/rel.trace"; : > "$trace"
run_traced "$trace" bash "$TMP/rel/run.sh" hit >"$TMP/rel.out" 2>&1
if [[ "$(cat "$TMP/rel.out")" == "then arm
case arm hit
loop body" ]]; then
  pass "the traced fixture ran unchanged (stdout and stderr carry no trace)"
else
  fail "the traced fixture's output changed"
  sed 's/^/      /' "$TMP/rel.out"
fi
executed_helper_lines "$trace" tiny.sh > "$TMP/rel.executed"
# 2 set, 3 if, 4 then arm, 8 case, 9 hit arm, 12 n=0, 13 while, 14/15 loop body
for want in 2 3 4 8 9 12 13 14 15; do
  if grep -qx "$want" "$TMP/rel.executed"; then pass "line $want of tiny.sh witnessed"; else fail "line $want of tiny.sh not witnessed"; fi
done
for absent in 6 10; do
  if grep -qx "$absent" "$TMP/rel.executed"; then fail "line $absent of tiny.sh reported executed though the arm never ran"; else pass "line $absent of tiny.sh correctly unexecuted"; fi
done
# The runner's own lines must not be attributed to the helper.
if grep -q "run\.sh" "$trace"; then
  pass "the runner's own trace records stay in the trace file"
else
  fail "the runner left no trace records at all — tracing itself is broken"
fi

echo "case: a branch line no fixture reaches is named, with the else arm covered only through its body"
uncovered_branches "$TMP/rel/scripts/tiny.sh" "$TMP/rel.executed" > "$TMP/rel.uncovered"
if [[ "$(cat "$TMP/rel.uncovered")" == "5 else" ]]; then
  pass "the unreached else arm is the only finding (the else line itself is never traced)"
else
  fail "expected only the else arm at line 5 as a finding"
  sed 's/^/      /' "$TMP/rel.uncovered"
fi
trace="$TMP/rel2.trace"; : > "$trace"
run_traced "$trace" bash "$TMP/rel/run.sh" other >"$TMP/rel2.out" 2>&1
cat "$TMP/rel.executed" <(executed_helper_lines "$trace" tiny.sh) | sort -nu > "$TMP/both.executed"
uncovered_branches "$TMP/rel/scripts/tiny.sh" "$TMP/both.executed" > "$TMP/both.uncovered"
if [[ ! -s "$TMP/both.uncovered" ]]; then
  pass "a fixture reaching both arms leaves no finding"
else
  fail "findings remain after both arms ran"
  sed 's/^/      /' "$TMP/both.uncovered"
fi

echo "case: an else arm ends at its own fi, not at a fi nested inside the arm"
cat > "$TMP/nested.sh" <<'SH'
if [[ "$1" == a ]]; then
  echo a
else
  if [[ "$1" == b ]]; then
    echo b
  fi
  echo tail
fi
SH
records="$(branch_records "$TMP/nested.sh")"
if [[ "$records" == "if 1 0
if 4 0
else 3 8" ]]; then
  pass "the else arm spans to the outer fi (line 8), past the nested if's fi, and the nested if is itself a branch line"
else
  fail "the else record does not close at the outer fi"
  printf '%s\n' "$records" | sed 's/^/      /'
fi

echo "case: a multi-line substitution body is named as unattributable, a one-line group is not"
cat > "$TMP/spans.sh" <<'SH'
ok_single_cmdsub="$(echo one)"
ok_single_procsub() { :; }
mapfile -t ok_list < <(echo one)
bad_cmdsub="$(
  echo two
)"
mapfile -t bad_list < <(
  echo three
)
SH
spans="$(unattributable_spans "$TMP/spans.sh")"
if [[ "$spans" == "4
7" ]]; then
  pass "only the multi-line \$(...) and <(...) openings are named"
else
  fail "the unattributable-span list is wrong"
  printf '%s\n' "$spans" | sed 's/^/      /'
fi

echo "case: the ratchet fails on growth, on an unlowered entry and on a stale one, and passes at the baseline"
cat > "$TMP/found" <<'EOF'
scripts/a.sh 2
scripts/b.sh 0
scripts/c.sh 1
EOF
out="$(ratchet_problems "$TMP/found" "scripts/a.sh=2" "scripts/c.sh=1")"
if [[ -z "$out" ]]; then
  pass "a baseline at the found counts passes"
else
  fail "a baseline at the found counts reports problems"
  printf '%s\n' "$out" | sed 's/^/      /'
fi
out="$(ratchet_problems "$TMP/found" "scripts/a.sh=1" "scripts/c.sh=1")"
if [[ "$out" == "scripts/a.sh: 2 unasserted branch lines, baseline allows 1" ]]; then
  pass "growth over the baseline fails"
else
  fail "growth over the baseline is not the only problem reported"
  printf '%s\n' "$out" | sed 's/^/      /'
fi
out="$(ratchet_problems "$TMP/found" "scripts/a.sh=2")"
if [[ "$out" == "scripts/c.sh: 1 unasserted branch lines, baseline allows 0" ]]; then
  pass "a helper without an entry must be fully asserted"
else
  fail "a helper without an entry is not the only problem reported"
  printf '%s\n' "$out" | sed 's/^/      /'
fi
out="$(ratchet_problems "$TMP/found" "scripts/a.sh=3" "scripts/b.sh=1" "scripts/c.sh=1")"
if [[ "$out" == "scripts/a.sh: 2 unasserted branch lines left, baseline allows 3 — lower BRANCH_BASELINE to 2
scripts/b.sh: 0 unasserted branch lines left, baseline allows 1 — lower BRANCH_BASELINE to nothing (delete the entry)" ]]; then
  pass "an unlowered entry fails"
else
  fail "unlowered entries are not exactly the problems reported"
  printf '%s\n' "$out" | sed 's/^/      /'
fi
out="$(ratchet_problems "$TMP/found" "scripts/a.sh=2" "scripts/c.sh=1" "scripts/gone.sh=1")"
if [[ "$out" == "scripts/gone.sh: in BRANCH_BASELINE but not a shell helper under scripts/ — delete the entry" ]]; then
  pass "a stale entry fails"
else
  fail "the stale entry is not the only problem reported"
  printf '%s\n' "$out" | sed 's/^/      /'
fi
out="$(ratchet_problems "$TMP/found" "scripts/a.sh=2" "scripts/b.sh=0" "scripts/c.sh=1")"
if [[ "$out" == "scripts/b.sh: BRANCH_BASELINE entry is 0 — delete the entry" ]]; then
  pass "an entry at zero fails"
else
  fail "an entry at zero is not the only problem reported"
  printf '%s\n' "$out" | sed 's/^/      /'
fi

# --- live gate -----------------------------------------------------------------

echo "case: every branch line of every shell helper is executed by its self-test, down to BRANCH_BASELINE"
HELPERS=(check-links.sh check-redirects.sh check-build-output.sh)
TRACE="$TMP/live.trace"; : > "$TRACE"
selftest_failed=0
for h in "${HELPERS[@]}"; do
  if ! run_traced "$TRACE" bash "$HERE/${h%.sh}.test.sh" >"$TMP/${h}.out" 2>&1; then
    fail "scripts/${h%.sh}.test.sh itself failed; fix it first"
    sed 's/^/      /' "$TMP/${h}.out"
    selftest_failed=1
  fi
done
if (( selftest_failed == 0 )); then
  : > "$TMP/found"
  detail=""
  for h in "${HELPERS[@]}"; do
    spans="$(unattributable_spans "$HERE/$h")"
    if [[ -n "$spans" ]]; then
      fail "scripts/$h carries a multi-line substitution body the trace cannot attribute"
      while read -r line; do
        slice="$(sed -n "${line}p" "$HERE/$h" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
        echo "      scripts/$h:$line \`$slice\` — move the body into a named function"
      done <<< "$spans"
      continue
    fi
    executed="$TMP/$h.executed"
    executed_helper_lines "$TRACE" "$h" > "$executed"
    if [[ ! -s "$executed" ]]; then
      fail "scripts/$h: no trace record at all — the floor collected nothing for it"
      echo "scripts/$h 999999" >> "$TMP/found"
      continue
    fi
    uncovered_branches "$HERE/$h" "$executed" > "$TMP/$h.uncovered"
    count="$(grep -c . "$TMP/$h.uncovered" || true)"
    echo "scripts/$h ${count:-0}" >> "$TMP/found"
    while read -r line kind; do
      [[ -n "${line:-}" ]] || continue
      slice="$(sed -n "${line}p" "$HERE/$h" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
      if (( ${#slice} > 60 )); then slice="${slice:0:57}..."; fi
      if [[ "$kind" == "else" ]]; then
        detail+="scripts/$h:$line \`$slice\` (else arm) never executed by the self-test fixtures (add a fixture that asserts what this branch decides)"$'\n'
      else
        detail+="scripts/$h:$line \`$slice\` never executed by the self-test fixtures (add a fixture that asserts what this branch decides)"$'\n'
      fi
    done < "$TMP/$h.uncovered"
  done
  entries=()
  for path in "${!BRANCH_BASELINE[@]}"; do
    entries+=("$path=${BRANCH_BASELINE[$path]}")
  done
  problems="$(ratchet_problems "$TMP/found" ${entries+"${entries[@]}"})"
  if [[ -n "$problems" ]]; then
    fail "the shell branch-coverage floor is not met"
    printf '%s\n' "$problems" | sed 's/^/      /'
    printf '%s' "$detail" | sed 's/^/      /'
  else
    pass "every branch line of every shell helper is executed or ratcheted"
  fi
fi

echo
echo "coverage-floor-sh self-test: $passes passed, $failures failed"
(( failures == 0 ))

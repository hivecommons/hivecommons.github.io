#!/usr/bin/env bash
# Branch-coverage floor over the shell CI helpers — the bash analog of
# scripts/coverage-floor.test.mjs (#472). The .mjs floor closes the
# "unasserted branch merges green" hole for the Node helpers by reading raw V8
# block coverage; V8 cannot see bash, so the shell helpers the PR-blocking jobs
# actually run — check-links.sh, check-redirects.sh and check-build-output.sh —
# kept exactly that hole: their fixture self-tests execute only the branches
# their fixtures happen to reach, so a branch added to one of them merged green
# even when no fixture asserted what it decides. This gate runs each helper's
# self-test once more with bash line tracing on — SHELLOPTS=xtrace is inherited
# by every bash child, the trace goes to a private fd through BASH_XTRACEFD so
# the self-tests' own stdout/stderr assertions are untouched, and PS4 carries
# BASH_SOURCE and LINENO — collects the set of executed lines of each helper,
# and fails naming each branch-taking line (if / elif / else / case / while /
# until, and every case arm) whose body no traced line fell in: file, line, the
# construct and the quoted source slice, so the fix is a fixture, not
# arithmetic.
#
# A branch counts as covered only when a command inside its body traced — the
# analog of the .mjs floor's "a range counts as executed if any process ran
# it": an if/elif whose condition merely evaluated, with the body never taken,
# stays a finding, exactly like a V8 block with count 0. Formatting
# assumptions, all met by the three helpers: branch bodies are indented deeper
# than their branch line (a one-line `if c; then cmd; fi` cannot distinguish
# then from else and counts its own line), and a case's arms sit at one fixed
# indent inside it. An arm or else with no commands at all decides nothing and
# is skipped. `&&`/`||` lists and `for` loops are not measured. Uncovered
# branches are ratcheted per helper through SHELL_BASELINE below: an entry may
# only be lowered (and is deleted at zero), a helper without one must be fully
# asserted, and a stale entry fails. Each rule has a fixture self-test. Zero
# dependencies beyond bash and awk. Usage: scripts/coverage-floor-sh.test.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

failures=0
passes=0

pass() { echo "  ok: $1"; ((passes++)); }
fail() { echo "  FAIL: $1"; ((failures++)); }

# The helpers this floor measures, each with the self-test that exercises it.
HELPERS=(check-links.sh check-redirects.sh check-build-output.sh)
SELFTESTS=(check-links.test.sh check-redirects.test.sh check-build-output.test.sh)

# Branch lines of the helpers their self-tests do not reach yet. Lower an entry
# when a fixture starts asserting one of them; delete it at zero; never raise
# one. The end state is an empty map and the same floor the scripts/*.mjs
# helpers already meet. check-links.sh:87 (`if [[ "$rel" == /* ]]` inside
# resolve_relative_path) is defensive: every caller has already routed
# root-relative URLs through the site-path branch, so no fixture input can
# reach it through the checker.
declare -A SHELL_BASELINE=(
  ["check-links.sh"]=1
)

# collect_pairs PAIRS SELFTEST... — run each self-test once with bash line
# tracing on and append one "basename lineno" pair per traced command to PAIRS
# (the fixtures copy the gates next to themselves, so a helper's traced lines
# carry its basename and its own line numbers). Returns non-zero when a
# self-test failed under tracing; the measurement is still taken, so the
# failure names the broken suite rather than a coverage number.
collect_pairs() {
  local pairs="$1"; shift
  local trace t ok=0
  trace="$(mktemp)"
  exec 9>>"$trace"
  for t in "$@"; do
    # PS4 must reach the child literally: bash expands BASH_SOURCE and LINENO
    # itself, once per traced line, in whichever bash child emits it.
    # shellcheck disable=SC2016
    if ! env SHELLOPTS=xtrace BASH_XTRACEFD=9 \
         PS4='+|COV|${BASH_SOURCE}|${LINENO}|' \
         bash "$t" >/dev/null 2>&1; then
      echo "  self-test $t exited non-zero under tracing (fix it first)"
      ok=1
    fi
  done
  exec 9>&-
  awk -F'|' '/^[+][+]*[|]COV[|]/ { src = $3; sub(/.*[/]/, "", src); print src, $4 }' "$trace" >>"$pairs"
  rm -f "$trace"
  return "$ok"
}

# branch_problems HELPER PAIRS — one line per branch-taking line of HELPER no
# traced command covered, sorted by line: "name:line kind `slice` never
# executed by the self-tests (add a fixture that asserts what this branch
# decides)". PAIRS holds the "basename lineno" pairs collect_pairs emitted.
branch_problems() {
  local helper="$1" pairs="$2"
  awk -v NAME="$(basename "$helper")" -v PAIRS="$pairs" '
    function clip(s) {
      if (length(s) > 60) s = substr(s, 1, 57) "..."
      return s
    }
    function problem(i) {
      printf "%s:%d %s `%s` never executed by the self-tests (add a fixture that asserts what this branch decides)\n", NAME, stack_line[i], stack_kind[i], clip(stack_src[i])
    }
    # A branch is covered when a command inside its body traced (stack_exec);
    # a same-line body (`if c; then cmd; fi`, `pat) cmd ;;`, `else cmd`) falls
    # back to the branch line itself, and a branch with no body at all counts
    # as covered when its decision traced. An arm or else with neither a body
    # nor a same-line command decides nothing and is skipped.
    function finalize(i, covered, skip) {
      skip = 0
      if (stack_kind[i] == "arm" || stack_kind[i] == "else") {
        if (!stack_same[i] && stack_cand[i] == 0) skip = 1
        else covered = stack_exec[i] > 0 || (stack_same[i] && stack_line[i] in exec)
      } else {
        covered = stack_exec[i] > 0 || ((stack_same[i] || stack_cand[i] == 0) && stack_line[i] in exec)
      }
      if (!skip && !covered) problem(i)
    }
    # A case arm: `pat) cmd ;;` / `pat|pat2)` — the text up to the first `)`
    # is a bare pattern (no whitespace, no parenthesis), so command lines like
    # `out+=("$seg")` or `(( x > 0 ))` inside an arm body cannot match.
    function isarm(s, p, head) {
      p = index(s, ")")
      if (p < 2) return 0
      head = substr(s, 1, p - 1)
      return head !~ /[ \t(]/
    }
    FILENAME == PAIRS { if ($1 == NAME) exec[$2] = 1; next }
    {
      t = $0
      sub(/^[ \t]+/, "", t)
      if (t == "" || substr(t, 1, 1) == "#") next
      # bash parses a `<(...)` / `>(...)` process substitution as its own unit
      # and reports LINENO in the coordinates of that unit, so no line inside
      # a multi-line one can be attributed to the file: their branch lines are
      # skipped rather than measured against the wrong numbers.
      copy = $0
      subst_opens = gsub(/<[(]/, "", copy) + gsub(/[>][(]/, "", copy)
      copy = $0
      subst_closes = gsub(/[)]/, "", copy)
      if (subst_depth > 0) {
        subst_depth += subst_opens - subst_closes
        if (subst_depth < 0) subst_depth = 0
        next
      }
      subst_depth = subst_opens - subst_closes
      if (subst_depth < 0) subst_depth = 0
      ind = match($0, /[^ \t]/) - 1
      word = t
      sub(/[^A-Za-z0-9_].*$/, "", word)
      # A same-or-lower-indent non-blank line closes every region it
      # terminates (fi/done/esac/else/elif, the next arm, or any statement at
      # the level of the construct the branch belongs to); a deeper line lies
      # inside it.
      while (n > 0 && stack_ind[n] >= ind) { finalize(n); n-- }
      for (i = 1; i <= n; i++) {
        stack_cand[i]++
        if (FNR in exec) stack_exec[i]++
      }
      if (word == "case") {
        # bash traces the `case ... in` word itself when the decision is
        # reached, so the case line is measured directly, without a region.
        casedepth++
        arm_ind[casedepth] = -1
        if (!(FNR in exec))
          printf "%s:%d case `%s` never executed by the self-tests (add a fixture that asserts what this branch decides)\n", NAME, FNR, clip(t)
        next
      }
      if (word == "esac") { if (casedepth > 0) casedepth--; next }
      if (casedepth > 0 && word != "if" && word != "elif" && word != "else" && word != "while" && word != "until" \
          && isarm(t) && (arm_ind[casedepth] < 0 || ind == arm_ind[casedepth])) {
        if (arm_ind[casedepth] < 0) arm_ind[casedepth] = ind
        n++
        stack_line[n] = FNR; stack_ind[n] = ind; stack_kind[n] = "arm"; stack_src[n] = t
        rest = substr(t, index(t, ")") + 1)
        gsub(/[ \t;]/, "", rest)
        stack_same[n] = (rest != "" && substr(rest, 1, 1) != "#")
        stack_cand[n] = 0; stack_exec[n] = 0
        next
      }
      if (word == "if" || word == "elif" || word == "else" || word == "while" || word == "until") {
        n++
        stack_line[n] = FNR; stack_ind[n] = ind; stack_kind[n] = word; stack_src[n] = t
        if (word == "else") stack_same[n] = (t ~ /^else[ \t]+[^ \t#]/)
        else stack_same[n] = (t ~ /;[ \t]*(then|do)[ \t]+[^ \t#]/)
        stack_cand[n] = 0; stack_exec[n] = 0
        next
      }
    }
    END { while (n > 0) { finalize(n); n-- } }
  ' "$pairs" "$helper" | LC_ALL=C sort -t: -k2,2n
}

# ratchet_problems HELPER COUNT — the lower-only/delete-at-zero rule the .mjs
# floor's TEST_HELPER_BASELINE uses, applied to the uncovered-branch count.
ratchet_problems() {
  local helper="$1" count="$2" name allowed
  name="$(basename "$helper")"
  if [[ ${SHELL_BASELINE[$name]+set} ]]; then
    allowed="${SHELL_BASELINE[$name]}"
    if ! [[ "$allowed" =~ ^[1-9][0-9]*$ ]]; then
      echo "scripts/$name: SHELL_BASELINE entry is \"$allowed\" — use a positive integer, or delete the entry at zero"
      return
    fi
  else
    allowed=0
  fi
  if (( count > allowed )); then
    echo "scripts/$name: $count uncovered branches, baseline allows $allowed"
  elif (( count < allowed )); then
    echo "scripts/$name: $count uncovered branches left, baseline allows $allowed — lower SHELL_BASELINE to $count (delete the entry at zero)"
  fi
}

expect_problem() { # expect_problem REGEX LABEL
  if grep -Eq -- "$1" <<<"$OUT"; then pass "$2"; else fail "$2 (no match for: $1)"; printf '%s\n' "$OUT" | sed 's/^/      /'; fi
}
expect_no_problem() { # expect_no_problem REGEX LABEL
  if grep -Eq -- "$1" <<<"$OUT"; then fail "$2 (unexpected match for: $1)"; printf '%s\n' "$OUT" | sed 's/^/      /'; else pass "$2"; fi
}
expect_count() { # expect_count WANT LABEL
  if [[ "$(grep -c . <<<"$OUT")" -eq "$1" ]]; then pass "$2"; else fail "$2 (wanted $1 findings, got $(grep -c . <<<"$OUT"))"; printf '%s\n' "$OUT" | sed 's/^/      /'; fi
}

# --- fixture self-tests ------------------------------------------------------

# A fixture helper shaped like the real gates: an if/elif/else chain, a case
# with a same-line arm, a multi-line arm and an empty arm, a while loop and a
# one-line if. The self-test below it decides which branches run.
FX="$TMP/fx"
mkdir -p "$FX/scripts"
cat > "$FX/scripts/gate.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
mode="${1:-}"
if [[ "$mode" == "one" ]]; then
  echo one
elif [[ "$mode" == "two" ]]; then
  echo two
else
  echo other
fi
case "$mode" in
  one) echo arm-one ;;
  two|three)
    echo arm-two
    ;;
  *) echo arm-star ;;
esac
n=0
while (( n < 1 )); do
  echo loop
  n=$((n + 1))
done
if [[ "$mode" == "one" ]]; then echo same-line-then; else echo same-line-else; fi
SH

line_of() { # line_of FILE PATTERN -> first line of FILE matching PATTERN
  grep -n -- "$2" "$1" | head -n 1 | cut -d: -f1
}

measure() { # measure OUTVAR HELPER SELFTEST
  local outvar="$1" helper="$2" selftest="$3"
  local pairs="$TMP/measure-pairs"
  : > "$pairs"
  collect_pairs "$pairs" "$selftest"
  printf -v "$outvar" '%s' "$(branch_problems "$helper" "$pairs")"
}

echo "case: a self-test reaching every branch reports no uncovered branch"
cat > "$FX/scripts/gate.test.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
for mode in one two other; do
  bash "$(dirname "${BASH_SOURCE[0]}")/gate.sh" "$mode" >/dev/null
done
SH
measure OUT "$FX/scripts/gate.sh" "$FX/scripts/gate.test.sh"
expect_count 0 "fully covered helper has no findings"
expect_no_problem 'never executed' "nothing is reported"

echo "case: a self-test reaching only the first branch names exactly the unreached ones"
cat > "$FX/scripts/gate.test.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/gate.sh" one >/dev/null
SH
measure OUT "$FX/scripts/gate.sh" "$FX/scripts/gate.test.sh"
expect_count 4 "only the elif, the else and the two unreached arms are findings"
expect_problem "^gate.sh:$(line_of "$FX/scripts/gate.sh" '^elif') elif .*\"two\"" "unreached elif body is named"
expect_problem "^gate.sh:$(line_of "$FX/scripts/gate.sh" '^else') else " "unreached else body is named"
expect_problem "^gate.sh:$(line_of "$FX/scripts/gate.sh" '^  two|three)') arm .*two[|]three" "unreached multi-line arm is named"
expect_problem "^gate.sh:$(line_of "$FX/scripts/gate.sh" '^  [*][)]') arm .[*][)] echo arm-star" "unreached same-line arm is named"
expect_no_problem "^gate.sh:$(line_of "$FX/scripts/gate.sh" '^if ') " "the taken if is not a finding"
expect_no_problem 'while' "the while body ran, so the loop is not a finding"
expect_no_problem "^gate.sh:$(line_of "$FX/scripts/gate.sh" 'same-line-then') " "a one-line if counts its own traced line"

echo "case: a while whose body never runs and a case never reached are findings"
cat > "$FX/scripts/loops.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
n=0
while (( n < 0 )); do
  echo never
  case "${1:-}" in
    x) echo ex ;;
  esac
  n=$((n + 1))
done
echo done
SH
cat > "$FX/scripts/loops.test.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/loops.sh" >/dev/null
SH
measure OUT "$FX/scripts/loops.sh" "$FX/scripts/loops.test.sh"
expect_count 3 "the dead loop body and the case and arm it never reaches are findings"
expect_problem "^loops.sh:$(line_of "$FX/scripts/loops.sh" '^while') while .*n < 0" "a loop whose body never ran is named"
expect_problem "^loops.sh:$(line_of "$FX/scripts/loops.sh" '^  case') case .*in" "a case line never reached is named"
expect_problem "^loops.sh:$(line_of "$FX/scripts/loops.sh" '^    x)') arm .x[)] echo ex" "an arm in a case never decided is named"

echo "case: an empty arm decides nothing and is skipped"
cat > "$FX/scripts/empty.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
case "${1:-}" in
  a) echo a ;;
  b) ;;
esac
if [[ "${1:-}" == "a" ]]; then
  echo then
fi
SH
cat > "$FX/scripts/empty.test.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/empty.sh" a >/dev/null
bash "$(dirname "${BASH_SOURCE[0]}")/empty.sh" b >/dev/null
SH
measure OUT "$FX/scripts/empty.sh" "$FX/scripts/empty.test.sh"
expect_count 0 "the empty arm is not a finding"
expect_no_problem 'arm' "the arm with no body is skipped"
expect_no_problem 'never executed' "the if and the case line both ran"

echo "case: a branch inside a function the self-test never calls is a finding"
cat > "$FX/scripts/deadfn.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
live() {
  if [[ "${1:-}" == "x" ]]; then echo lx; else echo le; fi
}
dead() {
  if [[ "${1:-}" == "y" ]]; then
    echo dead-then
  fi
}
live "${1:-}"
SH
cat > "$FX/scripts/deadfn.test.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/deadfn.sh" x >/dev/null
bash "$(dirname "${BASH_SOURCE[0]}")/deadfn.sh" z >/dev/null
SH
measure OUT "$FX/scripts/deadfn.sh" "$FX/scripts/deadfn.test.sh"
expect_count 1 "only the dead function's branch is a finding"
expect_problem "^deadfn.sh:$(line_of "$FX/scripts/deadfn.sh" '== "y"') if .*\"y\"" "the never-called function's if is named"

echo "case: branches inside a multi-line process substitution are skipped, not mis-measured"
cat > "$FX/scripts/prosub.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
mapfile -t items < <(
  printf 'a\nb\n' |
    while IFS= read -r f; do
      if [[ -n "$f" ]]; then
        echo "item $f"
      fi
    done
)
printf '%s\n' "${items[@]}"
SH
cat > "$FX/scripts/prosub.test.sh" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/prosub.sh" >/dev/null
SH
measure OUT "$FX/scripts/prosub.sh" "$FX/scripts/prosub.test.sh"
expect_count 0 "bash numbers lines inside <(...) in its own coordinates, so none is a finding"
expect_no_problem 'never executed' "the executed pipeline is not reported"

echo "case: the ratchet passes at the baseline and fails above, below and unshaped"
SHELL_BASELINE["gate.sh"]=4
OUT="$(ratchet_problems "$FX/scripts/gate.sh" 4)"
expect_count 0 "a count at the baseline passes"
OUT="$(ratchet_problems "$FX/scripts/gate.sh" 5)"
expect_problem '5 uncovered branches, baseline allows 4' "a count above the baseline fails"
OUT="$(ratchet_problems "$FX/scripts/gate.sh" 3)"
expect_problem 'lower SHELL_BASELINE to 3' "a count below the baseline asks to lower it"
OUT="$(ratchet_problems "$FX/scripts/loops.sh" 1)"
expect_problem '1 uncovered branches, baseline allows 0' "a helper without an entry must be fully asserted"
SHELL_BASELINE["gate.sh"]=0
OUT="$(ratchet_problems "$FX/scripts/gate.sh" 0)"
expect_problem 'delete the entry at zero' "a zero entry asks to be deleted"
unset 'SHELL_BASELINE[gate.sh]'

# --- live gate ---------------------------------------------------------------

echo "case: live — every branch of the three shell helpers is executed by its self-test, down to SHELL_BASELINE"
PAIRS="$TMP/live-pairs"
: > "$PAIRS"
if collect_pairs "$PAIRS" "${SELFTESTS[@]/#/$HERE/}"; then
  pass "the three self-tests pass under tracing"
else
  fail "a self-test failed under tracing; fix it before reading its coverage"
fi
baseline_stale=0
for key in "${!SHELL_BASELINE[@]}"; do
  found=0
  for helper in "${HELPERS[@]}"; do
    [[ "$key" == "$helper" ]] && found=1
  done
  if (( found == 0 )); then
    fail "scripts/$key is in SHELL_BASELINE but not one of the measured helpers — delete the entry"
    baseline_stale=1
  fi
done
if (( baseline_stale == 0 )); then
  pass "SHELL_BASELINE names only measured helpers"
fi
for helper in "${HELPERS[@]}"; do
  [[ -f "$HERE/$helper" ]] || { fail "scripts/$helper does not exist"; continue; }
  OUT="$(branch_problems "$HERE/$helper" "$PAIRS")"
  count="$(grep -c . <<<"$OUT")"
  RATCHET="$(ratchet_problems "$HERE/$helper" "$count")"
  if [[ -n "$RATCHET" ]]; then
    fail "$RATCHET"
    printf '%s\n' "$OUT" | sed 's/^/      /'
  else
    pass "scripts/$helper: branches covered down to the baseline ($count uncovered)"
  fi
done

echo
echo "coverage-floor-sh self-test: $passes passed, $failures failed"
(( failures == 0 ))

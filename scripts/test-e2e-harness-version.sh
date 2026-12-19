#!/usr/bin/env bash
set -euo pipefail

# Companion test for the browser-harness version check in e2e-harness-run.sh.
#
# Each case runs a copy of the real wrapper in a synthetic repo root. PATH holds only the
# fixture's own bin directory, so an installed browser-harness, Docker or Chrome can never be
# reached. The stubs record every call: a refusal has to happen before the wrapper creates its
# log file or registers its exit trap, because that trap itself calls the rejected tool and
# Docker. The matching case must reach the Docker stub, which proves that the check does not
# simply refuse everything.
#
# The versions are made up, so this file never becomes a second statement of the real pin.

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
pin_name="requirements-browser-harness.txt"
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/e2e-harness-version.XXXXXX")"
trap 'rm -rf "${tmp_dir:?}"' EXIT

bash_bin="$(command -v bash)"
docker_stub_exit=97

failures=0
cases=0

# --- fixture builders -------------------------------------------------------------------

write_stub() {
  printf '#!%s\n%s\n' "$bash_bin" "$2" > "$1"
  chmod +x "$1"
}

make_fixture() {
  local root="$tmp_dir/$1" tool
  mkdir -p "$root/scripts" "$root/bin"
  cp "$script_dir/e2e-harness-run.sh" "$root/scripts/"
  : > "$root/calls"
  for tool in dirname cat rm ps tail date sleep grep sed; do
    ln -s "$(command -v "$tool")" "$root/bin/$tool"
  done
  write_stub "$root/bin/mktemp" "echo \"mktemp \$*\" >> '$root/calls'; exec '$(command -v mktemp)' \"\$@\""
  write_stub "$root/bin/docker" "echo \"docker \$*\" >> '$root/calls'; exit $docker_stub_exit"
  write_stub "$root/bin/chrome" "echo \"chrome \$*\" >> '$root/calls'; exit 1"
  printf '%s' "$root"
}

# $2 is what `browser-harness --version` prints, $3 its exit code.
install_tool() {
  write_stub "$1/bin/browser-harness" "echo \"browser-harness \$*\" >> '$1/calls'
if [ \"\$*\" = --version ]; then echo '$2'; exit $3; fi"
}

# $2 is the whole content of the pin file, with printf escapes.
pin() {
  printf '%b' "$2" > "$1/scripts/$pin_name"
}

# --- assertions -------------------------------------------------------------------------

run_wrapper() {
  rc=0
  env -i PATH="$1/bin" TMPDIR="$tmp_dir" E2E_IMAGE=fixture:none CHROME_BIN="$1/bin/chrome" \
    "$bash_bin" "$1/scripts/e2e-harness-run.sh" > "$1/out" 2>&1 || rc=$?
}

report() {
  local name="$1" root="$2" problems="$3"
  cases=$((cases + 1))
  if [ -z "$problems" ]; then
    printf 'ok   %s (exit %d)\n' "$name" "$rc"
  else
    printf 'FAIL %s (exit %d):%s\n' "$name" "$rc" "$problems" >&2
    sed 's/^/       out:  /' "$root/out" >&2
    sed 's/^/       call: /' "$root/calls" >&2
    failures=$((failures + 1))
  fi
}

# Remaining arguments are literal texts the refusal has to contain.
expect_refusal() {
  local name="$1" root="$2" problems="" text
  shift 2
  run_wrapper "$root"
  [ "$rc" -eq 2 ] || problems+=" [want exit 2]"
  for text in "$@"; do
    grep -qF -- "$text" "$root/out" || problems+=" [message lacks: $text]"
  done
  if grep -qvxF 'browser-harness --version' "$root/calls"; then
    problems+=" [ran more than the version query]"
  fi
  report "$name" "$root" "$problems"
}

expect_start() {
  local name="$1" root="$2" problems=""
  run_wrapper "$root"
  [ "$rc" -eq "$docker_stub_exit" ] || problems+=" [want the Docker stub's exit $docker_stub_exit]"
  grep -q '^docker run ' "$root/calls" || problems+=" [never reached docker run]"
  report "$name" "$root" "$problems"
}

# --- installed version ------------------------------------------------------------------

root="$(make_fixture match)"
pin "$root" 'browser-harness==7.8.9\n'
install_tool "$root" 7.8.9 0
expect_start "matching version starts the run" "$root"

root="$(make_fixture mismatch)"
pin "$root" 'browser-harness==7.8.9\n'
install_tool "$root" 7.9.1 0
expect_refusal "another version" "$root" "found 7.9.1," "required 7.8.9." "install --force 'browser-harness==7.8.9'"

root="$(make_fixture prefix)"
pin "$root" 'browser-harness==7.8.9\n'
install_tool "$root" 7.8.90 0
expect_refusal "version that only starts like the pin" "$root" "found 7.8.90," "required 7.8.9."

root="$(make_fixture missing-tool)"
pin "$root" 'browser-harness==7.8.9\n'
expect_refusal "tool not installed" "$root" "found none," "required 7.8.9." "install --force 'browser-harness==7.8.9'"

root="$(make_fixture unknown)"
pin "$root" 'browser-harness==7.8.9\n'
install_tool "$root" unknown 0
expect_refusal "tool does not know its version" "$root" "found unknown," "required 7.8.9."

root="$(make_fixture empty-version)"
pin "$root" 'browser-harness==7.8.9\n'
install_tool "$root" "" 0
expect_refusal "tool prints nothing" "$root" "found unknown," "required 7.8.9."

root="$(make_fixture failed-query)"
pin "$root" 'browser-harness==7.8.9\n'
install_tool "$root" 7.8.9 1
expect_refusal "version query fails although it prints the pin" "$root" "found unknown," "required 7.8.9."

# --- pin file ---------------------------------------------------------------------------

root="$(make_fixture missing-pin)"
install_tool "$root" 7.8.9 0
expect_refusal "pin file missing" "$root" "$pin_name"

malformed_pin() {
  root="$(make_fixture "$1")"
  pin "$root" "$2"
  install_tool "$root" 7.8.9 0
  expect_refusal "pin file malformed: $1" "$root" "$pin_name"
}
malformed_pin empty ''
malformed_pin commented-out '# browser-harness==7.8.9\n'
malformed_pin range 'browser-harness>=7.8.9\n'
malformed_pin no-version 'browser-harness==\n'
malformed_pin two-pins 'browser-harness==7.8.9\nbrowser-harness==7.8.8\n'
malformed_pin other-package 'other-browser-harness==7.8.9\n'

# The committed pin itself has to be one the wrapper accepts.
root="$(make_fixture committed-pin)"
committed="no committed pin"
if [ -f "$script_dir/$pin_name" ]; then
  cp "$script_dir/$pin_name" "$root/scripts/"
  committed="$(cat "$script_dir/$pin_name")"
fi
expect_refusal "committed pin is readable" "$root" "found none," "install --force '$committed'"

echo "e2e-harness-version: $((cases - failures)) of $cases cases passed."
[ "$failures" -eq 0 ]

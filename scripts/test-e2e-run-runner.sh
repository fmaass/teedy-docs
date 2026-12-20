#!/usr/bin/env bash
set -euo pipefail

# Companion test for e2e-run.sh: where the browser of each suite runs, and which containers a run
# removes.
#
# On a shared machine Chromium must not see the host's network interfaces, so the functional suite
# runs in a container that shares the app container's network. In GitHub Actions it runs on the
# runner itself by default. Each case runs a copy of the real script in a synthetic repo root. PATH
# holds only the fixture's own bin directory, so nothing is ever started: the Docker stub keeps its
# "containers" as files named after their ID that hold the container's name, and like the real one it
# refuses a name that is taken and accepts a name or an ID for `rm`.

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/e2e-run-runner.XXXXXX")"
tmp_dir="$(cd "$tmp_dir" && pwd)"
trap 'rm -rf "${tmp_dir:?}"' EXIT

bash_bin="$(command -v bash)"
sleep_bin="$(command -v sleep)"
sep=$'\037'    # between recorded arguments, so that 'two words' differs from two arguments
failures=0
cases=0
problems=""
root=""
rc=0
pid=""

write_stub() {
  printf '#!%s\nroot=%q\nsep=%q\nsleep_bin=%q\n%s\n' "$bash_bin" "$root" "$sep" "$sleep_bin" "$2" > "$1"
  chmod +x "$1"
}

# Every recorded call is one line: the tool and its arguments, each followed by the separator.
# Variables that reach the specs are recorded as "env" lines.
# shellcheck disable=SC2016
record='record() { local line="" a; for a in "$@"; do line+="$a$sep"; done; printf "%s\n" "$line" >> "$root/calls"; }'

make_fixture() {
  local tool
  root="$tmp_dir/$1"
  problems=""
  mkdir -p "$root/scripts" "$root/bin" "$root/tmp" "$root/containers" "$root/docs-web/src/main/webapp"
  cp "$script_dir/e2e-run.sh" "$root/scripts/"
  : > "$root/calls"
  for tool in dirname mkdir mktemp rm date tail wc id; do
    ln -s "$(command -v "$tool")" "$root/bin/$tool"
  done
  write_stub "$root/bin/curl" "echo 200"
  # The app answers at once, so the script sleeps only while its cleanup waits for Docker.
  write_stub "$root/bin/sleep" ": > \"\$root/waiting\"; exec \"\$sleep_bin\" \"\${STUB_SLEEP:-\$1}\""
  write_stub "$root/bin/npx" "$record
record npx \"\$@\"; record env \"PLAYWRIGHT_BASE_URL=\$PLAYWRIGHT_BASE_URL\"; exit \"\${STUB_SUITE_EXIT:-0}\""
  # `node -e` is the script reading the Playwright version from package-lock.json.
  write_stub "$root/bin/node" "$record
if [ \"\$1\" = -e ]; then echo 7.8.9; exit; fi
record node \"\$@\"; record env \"PLAYWRIGHT_BASE_URL=\$PLAYWRIGHT_BASE_URL\"; exit \"\${STUB_CONTROL_EXIT:-0}\""
  # STUB_HOLD_CREATE=app|playwright: that container is created only once the file "release" exists,
  # with STUB_IGNORE_TERM=1 by a client that only SIGKILL ends.
  # STUB_FAIL_CREATE=app|playwright: creation fails and leaves an empty ID file.
  # STUB_HANG=1: the suite runs until its container is removed.
  # shellcheck disable=SC2016
  write_stub "$root/bin/docker" "$record"'
record docker "$@"
all="$*"; verb="$1"; shift
case "$verb" in
  inspect) echo true ;;
  logs) echo "log of $1" ;;
  rm)
    for target in "$@"; do
      for file in "$root"/containers/*; do
        [ -e "$file" ] || continue
        if [ "${file##*/}" = "$target" ] || [ "$(<"$file")" = "$target" ]; then rm "$file"; fi
      done
    done ;;
  run)
    name=""; cidfile=""; kind=app; before=""
    [[ "$all" != *playwright:v* ]] || kind=playwright
    for a in "$@"; do
      case "$before" in
        --name) name="$a" ;;
        --cidfile) cidfile="$a" ;;
        -e) [[ "$a" == *=* ]] || record env "$a=${!a}" ;;
      esac
      before="$a"
    done
    if [ -n "$name" ]; then
      for file in "$root"/containers/*; do
        if [ -e "$file" ] && [ "$(<"$file")" = "$name" ]; then echo "Conflict: $name is in use" >&2; exit 125; fi
      done
    fi
    if [ -n "$cidfile" ]; then
      [ ! -e "$cidfile" ] || { echo "container ID file found" >&2; exit 125; }
      : > "$cidfile"
    fi
    [ "${STUB_FAIL_CREATE:-}" != "$kind" ] || exit 125
    if [ "${STUB_HOLD_CREATE:-}" = "$kind" ]; then
      [ -z "${STUB_IGNORE_TERM:-}" ] || trap "" TERM
      echo "$$" > "$root/client"
      : > "$root/creating"
      for _ in {1..800}; do [ ! -e "$root/release" ] || break; "$sleep_bin" 0.05; done
      [ -e "$root/release" ] || exit 98
    fi
    n=1; while ! (set -o noclobber; : > "$root/id-$n") 2>/dev/null; do n=$((n + 1)); done
    id="$kind-id-$n"
    printf "%s" "$name" > "$root/containers/$id"
    [ -z "$cidfile" ] || printf "%s" "$id" > "$cidfile"
    : > "$root/created-$kind"
    if [ "$kind" = app ]; then exit "${STUB_START_EXIT:-0}"; fi
    if [ "${STUB_HANG:-}" = 1 ]; then
      for _ in {1..400}; do [ -e "$root/containers/$id" ] || exit 137; "$sleep_bin" 0.05; done
    fi
    [[ "$all" != *" --rm "* && "$all" != "run --rm "* ]] || rm -f "$root/containers/$id"
    case "$all" in
      *"playwright test"*) exit "${STUB_SUITE_EXIT:-0}" ;;
      *) exit "${STUB_CONTROL_EXIT:-0}" ;;
    esac ;;
esac'
}

# Arguments before -- are environment settings, the others go to the script. With foreign=1, two
# containers of another run already have the names this run's shell PID leads to.
foreign=0
start_script() {
  local settings=()
  while [ "$1" != -- ]; do settings+=("$1"); shift; done
  shift
  # The PID survives both execs, so $! is the script itself.
  # shellcheck disable=SC2016
  FOREIGN="$foreign" ROOT="$root" "$bash_bin" -c '
    if [ "$FOREIGN" = 1 ]; then
      printf "teedy-e2e-%s" "$$" > "$ROOT/containers/foreign-app"
      printf "teedy-e2e-%s-runner" "$$" > "$ROOT/containers/foreign-runner"
    fi
    cd "$ROOT/tmp"
    exec env -i "$@"' start \
    PATH="$root/bin" TMPDIR="$root/tmp" E2E_IMAGE=fixture:none E2E_PORT=18099 \
    ${settings[@]+"${settings[@]}"} "$bash_bin" "$root/scripts/e2e-run.sh" "$@" > "$root/out" 2>&1 &
  pid=$!
}
# A script that does not end within 20 seconds is stopped, together with its Docker client.
end_script() {
  local _
  for _ in {1..400}; do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.05
  done
  if kill -KILL "$pid" 2>/dev/null; then
    problems+=" [did not end]"
    [ ! -e "$root/client" ] || kill -KILL "$(<"$root/client")" 2>/dev/null || true
  fi
  rc=0
  wait "$pid" 2>/dev/null || rc=$?
}
run_script() { start_script "$@"; end_script; }

wait_for() {
  local _
  for _ in {1..400}; do
    [ ! -e "$root/$1" ] || return 0
    sleep 0.05
  done
  problems+=" [never saw $1]"
}

want_exit() { [ "$rc" -eq "$1" ] || problems+=" [want exit $1]"; }

# Number of recorded calls holding these arguments next to each other. A leading ^ or a trailing $
# argument ties them to the start or the end of the call.
count_calls() {
  local text="" a line found=0 from=0 to=0
  if [ "$1" = ^ ]; then from=1; shift; fi
  for a in "$@"; do
    if [ "$a" = '$' ]; then to=1; else text+="$a$sep"; fi
  done
  while IFS= read -r line; do
    [ "$from" = 1 ] || line="$sep$line"
    case "$from$to" in
      00) [[ "$line" == *"$sep$text"* ]] ;;
      01) [[ "$line" == *"$sep$text" ]] ;;
      10) [[ "$line" == "$text"* ]] ;;
      11) [[ "$line" == "$text" ]] ;;
    esac && found=$((found + 1))
  done < "$root/calls"
  echo "$found"
}
want_calls() {
  local want="$1" found
  shift
  found="$(count_calls "$@")"
  [ "$found" -eq "$want" ] || problems+=" [want $want calls, found $found: $*]"
}

# The exact IDs removed, in order, and the containers left at the end.
want_removed() {
  local line removed=""
  while IFS= read -r line; do
    [[ "$line" != "docker${sep}rm$sep"* ]] || { line="${line#"docker${sep}rm$sep-f$sep"}"; removed+=" ${line%"$sep"}"; }
  done < "$root/calls"
  [ "${removed# }" = "$*" ] || problems+=" [want removed: $*; found:$removed]"
}
want_left() {
  local file left=""
  for file in "$root"/containers/*; do [ ! -e "$file" ] || left+=" ${file##*/}"; done
  [ "${left# }" = "$*" ] || problems+=" [want left: $*; found:$left]"
  for file in "$root"/tmp/*; do [ ! -e "$file" ] || problems+=" [temporary file left: ${file##*/}]"; done
}

report() {
  cases=$((cases + 1))
  if [ -z "$problems" ]; then
    printf 'ok   %s\n' "$1"
  else
    printf 'FAIL %s (exit %d):%s\n' "$1" "$rc" "${problems//$sep/ }" >&2
    sed 's/^/       out:  /' "$root/out" >&2
    tr "$sep" '|' < "$root/calls" | sed 's/^/       call: /' >&2
    failures=$((failures + 1))
  fi
}

image=mcr.microsoft.com/playwright:v7.8.9-jammy
controls=scripts/verify-cleanup-controls.mjs

# --- where the browser runs ---------------------------------------------------------------------

make_fixture local
run_script E2E_SAMPLE='two  words' -- --project=desktop 'two words'
want_exit 0
want_calls 3 ^ docker run
want_calls 1 -d --name "teedy-e2e-$pid" --add-host=host.docker.internal:127.0.0.1
want_calls 2 --network "container:teedy-e2e-$pid"
want_calls 1 "$image" npx playwright test --grep-invert '@visual|@flaky' --project=desktop 'two words' '$'
want_calls 1 "$image" node "$controls" '$'
want_calls 2 -e PLAYWRIGHT_BASE_URL=http://localhost:8080
want_calls 2 --ulimit core=0
want_calls 2 ^ env 'E2E_SAMPLE=two  words' '$'
want_calls 2 ^ env "E2E_DIAG_DIR=$root/e2e-artifacts" '$'
want_calls 2 -v "$root/e2e-artifacts:$root/e2e-artifacts"
want_calls 0 ^ npx
want_calls 0 ^ node
want_removed app-id-1
want_left
report "a local run keeps the browser off the host's network"

make_fixture cpuset
run_script E2E_CPUSET=0,1 --
want_exit 0
want_calls 3 --cpuset-cpus=0,1
report "E2E_CPUSET pins the browser as well as the app"

make_fixture ci-flag
run_script CI=1 --
want_exit 0
want_calls 2 -e CI=1
want_calls 2 --network "container:teedy-e2e-$pid"
want_calls 0 ^ npx
report "CI=1 on a developer's machine is still a local run"

want_host_run() { # $1 is the expected --grep-invert value, the others the expected extra arguments
  local invert="$1"
  shift
  want_exit 0
  want_calls 1 ^ docker run
  want_calls 1 -d --name "teedy-e2e-$pid" --add-host=host.docker.internal:host-gateway
  want_calls 1 ^ npx playwright test --grep-invert "$invert" "$@" '$'
  want_calls 1 ^ node "$controls" '$'
  want_calls 2 ^ env PLAYWRIGHT_BASE_URL=http://localhost:18099 '$'
  want_removed app-id-1
  want_left
}

make_fixture actions
run_script CI=true GITHUB_ACTIONS=true -- --project=desktop 'two words'
want_host_run '@visual|@flaky' --project=desktop 'two words'
report "GitHub Actions runs the browser on the runner by default"

make_fixture nightly
run_script CI=true GITHUB_ACTIONS=true E2E_INCLUDE_FLAKY=1 --
want_host_run '@visual'
report "the nightly setting includes the @flaky specs in GitHub Actions"

make_fixture nightly-local
run_script E2E_INCLUDE_FLAKY=1 --
want_exit 0
want_calls 1 "$image" npx playwright test --grep-invert '@visual' '$'
report "the nightly setting includes the @flaky specs in the container"

make_fixture override-host
run_script E2E_RUNNER=host --
want_host_run '@visual|@flaky'
report "E2E_RUNNER=host runs the browser on the host"

make_fixture relative-tmpdir
run_script E2E_RUNNER=host TMPDIR=. --
want_host_run '@visual|@flaky'
report "a relative TMPDIR does not hide the app container from the cleanup"

make_fixture override-container
run_script GITHUB_ACTIONS=true E2E_RUNNER=container --
want_exit 0
want_calls 2 --network "container:teedy-e2e-$pid"
want_calls 0 ^ npx
report "E2E_RUNNER=container also holds in GitHub Actions"

make_fixture unknown
run_script E2E_RUNNER=hosts --
want_exit 1
want_calls 0 ^ docker
report "an unknown E2E_RUNNER stops before anything is started"

for where in '' GITHUB_ACTIONS=true; do
  make_fixture "visual${where:+-actions}"
  run_script E2E_VISUAL_ONLY=1 ${where:+"$where"} --
  want_exit 0
  want_calls 2 ^ docker run
  want_calls 1 -d --name "teedy-e2e-$pid" --add-host=host.docker.internal:host-gateway
  want_calls 1 --network "container:teedy-e2e-$pid"
  want_calls 1 "$image" npx playwright test visual.spec --grep @visual '$'
  want_calls 1 --ulimit core=0
  want_calls 0 ^ npx
  want_calls 0 ^ node
  want_removed app-id-1
  want_left
  report "the visual suite stays in its container${where:+ in GitHub Actions}"
done

# --- failures, and which containers a run removes -----------------------------------------------

make_fixture red
run_script STUB_SUITE_EXIT=3 --
want_exit 3
want_calls 0 node "$controls"
want_removed playwright-id-2 app-id-1
want_left
report "a red suite fails the run"

for where in '' GITHUB_ACTIONS=true; do
  make_fixture "control${where:+-actions}"
  run_script STUB_CONTROL_EXIT=4 ${where:+"$where"} --
  want_exit 4
  if [ -z "$where" ]; then want_removed playwright-id-3 app-id-1; else want_removed app-id-1; fi
  want_left
  report "a failed cleanup-control check fails the run${where:+ in GitHub Actions}"
done

foreign=1
make_fixture name-taken
run_script --
want_exit 125
want_calls 0 ^ docker logs
want_removed
want_left foreign-app foreign-runner
report "a run that cannot start leaves the container that holds its name alone"

make_fixture before-docker
run_script E2E_IMAGE= --
want_exit 127
want_calls 0 ^ docker
want_left foreign-app foreign-runner
report "a run that fails before Docker removes nothing"
foreign=0

make_fixture start-failure
run_script STUB_START_EXIT=125 --
want_exit 125
want_calls 1 ^ docker logs app-id-1
want_calls 1 ^ docker run
want_removed app-id-1
want_left
report "an app container that was created but could not start is removed"

make_fixture interrupted-suite
start_script STUB_HANG=1 --
wait_for created-playwright
kill -TERM "$pid"
end_script
want_exit 143
want_removed playwright-id-2 app-id-1
want_left
report "a run stopped in the middle of the suite removes both of its containers"

# The signal arrives before Docker has reported an ID; the container appears only afterwards.
for kind in app playwright; do
  make_fixture "interrupted-$kind"
  start_script "STUB_HOLD_CREATE=$kind" STUB_HANG=1 --
  wait_for creating
  kill -TERM "$pid"
  wait_for waiting
  : > "$root/release"
  end_script
  wait_for "created-$kind"
  want_exit 143
  if [ "$kind" = app ]; then want_removed app-id-1; else want_removed playwright-id-2 app-id-1; fi
  want_left
  report "a run stopped while docker run creates the $kind container still removes it"
done

# Docker never answers. The other container of the run still has to go, and so does the client.
for kind in app playwright; do
  for stubborn in '' 1; do
    make_fixture "stalled-$kind${stubborn:+-stubborn}"
    start_script "STUB_HOLD_CREATE=$kind" "STUB_IGNORE_TERM=$stubborn" STUB_SLEEP=0.01 --
    wait_for creating
    kill -TERM "$pid"
    end_script
    want_exit 143
    if kill -0 "$(<"$root/client")" 2>/dev/null; then problems+=" [the Docker client still runs]"; fi
    if [ "$kind" = app ]; then want_removed; else want_removed app-id-1; fi
    want_left
    report "a run stopped while the $kind container is never created ends${stubborn:+ even if docker run ignores SIGTERM}"
  done
done

for kind in app playwright; do
  make_fixture "no-id-$kind"
  run_script "STUB_FAIL_CREATE=$kind" --
  want_exit 125
  if [ "$kind" = app ]; then want_removed; else want_removed app-id-1; fi
  want_left
  report "a failed creation of the $kind container leaves nothing of it to remove"
done

echo "e2e-run runner: $((cases - failures))/${cases} cases passed."
[ "$failures" -eq 0 ]

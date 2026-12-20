#!/usr/bin/env bash
# End-to-end test harness for Teedy.
#
# Boots the production Docker image standalone (no DATABASE_URL -> embedded H2,
# default admin/admin) on port 8080 at context path "/", waits for /api/user to
# serve, runs the Playwright suite against it, and tears the container down. This
# is the single entrypoint both CI and a local developer call.
#
# The Playwright login uses Teedy's NATIVE form login (admin/admin) — NOT Authelia
# (Authelia only fronts production).
#
# Two run modes (OS-consistent visual baselines — see below):
#   DEFAULT (functional):  runs the whole suite, but EXCLUDES the pixel-comparison visual
#                          specs (`--grep-invert @visual`). In GitHub Actions it runs on the
#                          runner itself by default. That runner (ubuntu-latest = Noble) has different
#                          system fonts than the jammy container the visual baselines were
#                          generated in, so a pixel-diff there would flake. Everywhere else it
#                          runs in that jammy container, like the visual suite: Chromium drops
#                          every open request with net::ERR_NETWORK_CHANGED when an interface of
#                          its network appears or goes, and on a shared machine any other
#                          container that starts or stops does that (see E2E_RUNNER).
#                          The deterministic FUNCTIONAL specs (incl. the German-overflow
#                          checks) still run here at both viewports.
#   VISUAL-ONLY (E2E_VISUAL_ONLY=1): runs ONLY the `@visual` specs INSIDE the
#                          `mcr.microsoft.com/playwright:v1.<ver>-jammy` container joined to
#                          the app container's network namespace (so the app is reachable
#                          as http://localhost:8080 — Teedy's session cookie only sticks on
#                          a `localhost` origin). This is the EXACT environment the
#                          committed `*-linux.png` baselines match, so the diff is a real,
#                          reliable gate. The Playwright image tag is pinned to the repo's
#                          @playwright/test version (from package-lock.json).
#
# Usage:
#   scripts/e2e-run.sh                          # build image, run FUNCTIONAL suite
#   E2E_IMAGE=teedy:local scripts/e2e-run.sh    # reuse an already-built image
#   E2E_SHELL=new scripts/e2e-run.sh            # FUNCTIONAL suite in the new application shell
#   E2E_VISUAL_ONLY=1 E2E_IMAGE=teedy:local scripts/e2e-run.sh   # visual gate in jammy container
#
# Env:
#   E2E_IMAGE     image ref to boot (default: build ./ as teedy-e2e:local)
#   E2E_PORT      host port to expose 8080 on (default 8080)
#   E2E_TIMEOUT   seconds to wait for /api/user readiness (default 180)
#   E2E_ALLOW_STALE_WAR   set to 1 to skip the reused-WAR/pom version match check
#   E2E_VISUAL_ONLY       set to 1 to run ONLY the @visual pixel specs in the jammy container
#   E2E_SHELL     application shell the functional suite runs in: old (default) or new. Any other
#                   value stops the run, and so does new together with E2E_VISUAL_ONLY=1,
#                   whose baselines show the old shell.
#   E2E_RUNNER      where the FUNCTIONAL suite runs: container (default) or host (default in
#                   GitHub Actions). In the container the browser shares the app container's
#                   network and sees none of the host's interfaces. Use host for a headed
#                   browser; it needs `npx playwright install chromium` once.
#   E2E_CPUSET      value for the app container's `--cpuset-cpus` (e.g. "0,1"), to reproduce a
#                   contended, low-core environment (#186 flake repro). With E2E_RUNNER=container
#                   the Playwright container gets the same cores; with E2E_RUNNER=host pin the
#                   Playwright runner to them with `taskset -c 0,1 scripts/e2e-run.sh`.
#   E2E_DOCKER_ARGS extra, word-split arguments spliced into the app container's `docker run`
#                   (e.g. "--memory=2g --cpus=2"). Applies to the app container only.
#   E2E_ARTIFACT_DIR  where the run's diagnostics are written (default <repo>/e2e-artifacts,
#                   which is git-ignored): the app container's FULL server log, and the
#                   admin-baseline drift journal the e2e fixtures append to.
#   In a functional run every E2E_* variable also reaches the specs. The visual container gets none.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
webapp="${repo_root}/docs-web/src/main/webapp"

# Checked before anything is built or started: a misspelt value must not cost a container, let alone
# end in a green run of the other shell. e2e/shell.ts holds the same rule for a direct Playwright run.
case "${E2E_SHELL-old}" in
  old) ;;
  new)
    if [ "${E2E_VISUAL_ONLY:-}" = "1" ]; then
      echo "FAIL: the visual baselines show the old shell; E2E_VISUAL_ONLY=1 cannot run with E2E_SHELL=new." >&2
      exit 1
    fi
    ;;
  *)
    echo "FAIL: E2E_SHELL must be \"old\" or \"new\", not \"${E2E_SHELL}\"." >&2
    exit 1
    ;;
esac

image="${E2E_IMAGE:-}"
host_port="${E2E_PORT:-8080}"
max_wait="${E2E_TIMEOUT:-180}"
container="teedy-e2e-$$"

if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
  runner="${E2E_RUNNER:-host}"
else
  runner="${E2E_RUNNER:-container}"
fi
case "${runner}" in
  container|host) ;;
  *)
    echo "FAIL: E2E_RUNNER must be \"container\" or \"host\", not \"${runner}\"." >&2
    exit 1
    ;;
esac
# The visual suite always runs in its container below, whichever valid E2E_RUNNER is set.
if [ "${E2E_VISUAL_ONLY:-}" = "1" ]; then
  runner="visual"
fi

# Diagnostics survive the run (#186). The old teardown printed `docker logs | tail -n 200`
# and then removed the container, so the SERVER side of any failure — the stack trace, the
# 429, the request that never arrived — was destroyed seconds after the report was written.
# The full log is now written to a file first; the console still gets the same 200-line tail.
artifact_dir="${E2E_ARTIFACT_DIR:-${repo_root}/e2e-artifacts}"
run_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
server_log="${artifact_dir}/server-${run_stamp}-${container}.log"
mkdir -p "${artifact_dir}"
# Absolute, because it is also mounted into the Playwright container.
artifact_dir="$(cd "${artifact_dir}" && pwd)"
# Read by e2e/fixtures.ts so the fixture-level diagnostics land beside the server log.
export E2E_DIAG_DIR="${artifact_dir}"

# Docker writes the ID of every container this run creates to a file in here. Cleanup goes by these
# IDs alone: the name above is built from the PID, so a container left by an earlier run can have it.
# The path has to be absolute even if TMPDIR is not: a host run changes the directory later.
cid_dir="$(mktemp -d "${TMPDIR:-/tmp}/teedy-e2e.XXXXXX")"
case "${cid_dir}" in /*) ;; *) cid_dir="${PWD}/${cid_dir}" ;; esac
app_cid_file="${cid_dir}/app"
cid_file=""

# `docker run`, with the container ID recorded in the file given first. It runs in the background,
# so that a signal ends this script at once and cleanup can see whether Docker is still at work.
docker_run() {
  local status=0
  cid_file="$1"
  shift
  docker run --cidfile "${cid_file}" "$@" &
  wait "$!" || status=$?
  return "${status}"
}

cleanup() {
  local file client tick
  # Stopped while `docker run`, the only background job, was still creating its container: give it
  # 30 seconds to report the ID. If it does not, end it, after 5 more seconds with SIGKILL.
  for ((tick = 0; tick < 200; tick++)); do
    client="$(jobs -pr)"
    if [ -z "${client}" ] || [ -s "${cid_file}" ]; then break; fi
    case "${tick}" in
      150) kill -TERM "${client}" 2>/dev/null || true ;;
      175) kill -KILL "${client}" 2>/dev/null || true ;;
    esac
    sleep 0.2
  done
  # Left here only if the Playwright container failed or was interrupted.
  for file in "${cid_dir}"/playwright-*; do
    if [ -s "${file}" ]; then
      docker rm -f "$(<"${file}")" >/dev/null 2>&1 || true
    fi
  done
  if [ -s "${app_cid_file}" ]; then
    docker logs "$(<"${app_cid_file}")" >"${server_log}" 2>&1 || true
    echo "::group::container logs (${container}) — last 200 of $(wc -l <"${server_log}" 2>/dev/null || echo 0) lines"
    tail -n 200 "${server_log}" 2>/dev/null || true
    echo "::endgroup::"
    echo "Full server log preserved at ${server_log}"
    docker rm -f "$(<"${app_cid_file}")" >/dev/null 2>&1 || true
  fi
  rm -rf "${cid_dir:?}"
}
trap cleanup EXIT

if [ -z "${image}" ]; then
  image="teedy-e2e:local"
  # The Dockerfile COPYies a pre-built prod WAR (docs-web/target/docs-web-*.war)
  # rather than building inside the image — build it first unless it already exists
  # (CI's `build` job produces it; a local run builds it here).
  war_glob=("${repo_root}"/docs-web/target/docs-web-*.war)
  if [ ! -e "${war_glob[0]}" ]; then
    echo "Building production WAR (./mvnw -Pprod -DskipTests clean install)..."
    # Stamp the build commit (#275) so the About dialog matches the CI-built image (CI stamps
    # GITHUB_SHA); an unstamped build renders no commit link and diverges from the visual baseline.
    "${repo_root}/mvnw" -f "${repo_root}/pom.xml" -Pprod -DskipTests clean install \
      -Dbuild.commit="$(git -C "${repo_root}" rev-parse HEAD 2>/dev/null || echo unknown)"
  else
    # A REUSED WAR must match the current pom version — a stale WAR (e.g. a v3.3.0
    # artifact left in target while the tree is v3.4.0) silently boots the OLD app
    # under the CURRENT specs and produces bogus failures (2026-07-11). Fail loudly;
    # E2E_ALLOW_STALE_WAR=1 overrides for a deliberate cross-version run.
    war_file="$(basename "${war_glob[0]}")"
    war_version="${war_file#docs-web-}"
    war_version="${war_version%.war}"
    # Parent pom carries the authoritative version (literal <version> under docs-parent).
    pom_version="$(sed -n '/<artifactId>docs-parent<\/artifactId>/,/<\/version>/{s/.*<version>\(.*\)<\/version>.*/\1/p;}' "${repo_root}/pom.xml" | head -n1)"
    if [ -z "${pom_version}" ]; then
      echo "FAIL: could not read the project version from ${repo_root}/pom.xml." >&2
      exit 1
    fi
    if [ "${war_version}" != "${pom_version}" ]; then
      if [ "${E2E_ALLOW_STALE_WAR:-}" = "1" ]; then
        echo "WARNING: reusing WAR ${war_file} (v${war_version}) against pom v${pom_version} — E2E_ALLOW_STALE_WAR=1 set." >&2
      else
        echo "FAIL: reused WAR ${war_file} is v${war_version} but the tree is v${pom_version}." >&2
        echo "       A stale WAR runs the OLD app under the CURRENT specs (bogus failures)." >&2
        echo "       Rebuild it (./mvnw -Pprod -DskipTests clean install) or set E2E_ALLOW_STALE_WAR=1." >&2
        exit 1
      fi
    fi
  fi
  echo "Building Docker image ${image}..."
  docker build -t "${image}" "${repo_root}"
fi

# --add-host maps host.docker.internal to wherever the test process runs, so the app can
#   reach a listener in it (webhook-delivery.spec.ts): the host gateway, or loopback when
#   the Playwright container shares the app's network. The alias is built in on Docker
#   Desktop (macOS/Windows); on Linux/CI this is what makes it resolve at all.
# DOCS_WEBHOOK_ALLOW_PRIVATE lets that same test register a webhook whose URL points at
#   the (private) host gateway — the SSRF guard blocks private targets by default.
#
# E2E_CPUSET / E2E_DOCKER_ARGS splice extra flags into this one `docker run` so a run can be
# constrained without editing the harness — the 2-core pin used to reproduce the #186 flake
# cluster (E2E_CPUSET, see the top) needs no other hook.
listener_address="host-gateway"
if [ "${runner}" = "container" ]; then
  listener_address="127.0.0.1"
fi
run_args=()
if [ -n "${E2E_CPUSET:-}" ]; then
  run_args+=(--cpuset-cpus="${E2E_CPUSET}")
fi
if [ -n "${E2E_DOCKER_ARGS:-}" ]; then
  # Deliberate word splitting: the variable carries several flags.
  # shellcheck disable=SC2206
  run_args+=(${E2E_DOCKER_ARGS})
fi

extra_desc=""
if [ ${#run_args[@]} -gt 0 ]; then
  extra_desc=" (extra docker args: ${run_args[*]})"
fi
echo "Starting container from ${image} (embedded H2, port ${host_port})${extra_desc}..."
docker_run "${app_cid_file}" -d --name "${container}" \
  --add-host="host.docker.internal:${listener_address}" \
  -e DOCS_WEBHOOK_ALLOW_PRIVATE=true \
  ${run_args[@]+"${run_args[@]}"} \
  -p "${host_port}:8080" "${image}" >/dev/null

url="http://localhost:${host_port}/api/user"
echo "Waiting up to ${max_wait}s for ${url} to return HTTP 200..."
deadline=$(( $(date +%s) + max_wait ))
while true; do
  if [ "$(docker inspect -f '{{.State.Running}}' "${container}" 2>/dev/null || echo false)" != "true" ]; then
    echo "FAIL: container exited before serving /api/user."
    exit 1
  fi
  code="$(curl -s -o /dev/null -w '%{http_code}' "${url}" || echo 000)"
  if [ "${code}" = "200" ]; then
    echo "OK: /api/user returned HTTP 200 — app is up."
    break
  fi
  if [ "$(date +%s)" -ge "${deadline}" ]; then
    echo "FAIL: /api/user did not return 200 within ${max_wait}s (last code: ${code})."
    exit 1
  fi
  sleep 3
done

if [ "${runner}" != "host" ]; then
  # The image tag is pinned to the repo's resolved @playwright/test version, so the browser is
  # the one the specs expect and the renderer matches the baselines. Derive it from
  # package-lock.json.
  pw_version="$(node -e "process.stdout.write(require('${webapp}/package-lock.json').packages['node_modules/@playwright/test'].version)")"
  if [ -z "${pw_version}" ]; then
    echo "FAIL: could not resolve @playwright/test version from package-lock.json." >&2
    exit 1
  fi
  pw_image="mcr.microsoft.com/playwright:v${pw_version}-jammy"
fi

# Extra `docker run` arguments of the functional suite. The visual suite needs none.
playwright_args=()
if [ "${runner}" = "container" ]; then
  # --init reaps the processes of browsers that crashed or were killed during a long run.
  # The artifact directory keeps its path, because E2E_DIAG_DIR names it.
  playwright_args+=(--init -v "${artifact_dir}:${artifact_dir}")
  if [ -n "${E2E_CPUSET:-}" ]; then
    playwright_args+=(--cpuset-cpus="${E2E_CPUSET}")
  fi
  for name in $(compgen -e E2E_); do
    playwright_args+=(-e "${name}")
  done
fi

# Run a command in the webapp directory of the Playwright container, which shares the app
# container's network namespace: the app is reachable as http://localhost:8080 (Teedy's session
# cookie only sticks on a `localhost` origin — a non-localhost host makes the post-login
# /api/user come back anonymous and the form login never completes).
playwright_runs=0
in_playwright_container() {
  playwright_runs=$((playwright_runs + 1))
  # --ipc=host avoids Chromium /dev/shm exhaustion; --network container: shares the
  # app's netns; mount the repo so the specs + committed baselines are visible.
  #
  # --ulimit core=0: a browser process that crashes would leave its dump, about 80 MB, in the
  # mounted repo. Docker sets no limit of its own, a shell usually does.
  #
  # --user pins the runner to the INVOKING host identity (#219). This container writes
  # into the bind-mounted repo — test-results/, playwright-report/, e2e/.auth/admin.json
  # (global setup runs here too) and e2e-artifacts/ — and as root every one of those came
  # out root:root, so the next HOST-side `npx playwright test` died with EACCES and the
  # files could only be removed by another root container. Owning them as the caller is
  # what prevents that, and it covers every path the run touches rather than a list of
  # the three we happen to know about.
  #
  # HOME is pinned alongside it because the image's only passwd entry in this range is
  # uid 1000 (`pwuser`): the GitHub runner calls as uid 1001, Docker finds no entry and
  # falls back to HOME=/, which the unprivileged process cannot write. That is a guard,
  # not a fix for an observed break — the @visual suite was run at uid 1001 both with and
  # without it and passed 28/28 either way, because the browsers come from the image's
  # world-readable /ms-playwright (PLAYWRIGHT_BROWSERS_PATH) and neither npx nor Chromium
  # needed to write a home directory. It costs one flag to stop that from being load-
  # bearing on a Playwright bump.
  docker_run "${cid_dir}/playwright-${playwright_runs}" \
    --rm ${playwright_args[@]+"${playwright_args[@]}"} \
    --ipc=host --network "container:${container}" --ulimit core=0 \
    --user "$(id -u):$(id -g)" \
    -v "${repo_root}:/work" -w /work/docs-web/src/main/webapp \
    -e HOME=/tmp \
    -e PLAYWRIGHT_BASE_URL="http://localhost:8080" \
    -e CI="${CI:-}" \
    "${pw_image}" \
    "$@"
  # It ended by itself and --rm removed it.
  rm -f "${cid_file}"
}

if [ "${runner}" = "visual" ]; then
  # VISUAL GATE: run ONLY the @visual pixel specs INSIDE the pinned Playwright jammy
  # container. This is the exact OS/font environment the committed *-linux.png baselines
  # were generated in, so the diff is reliable.
  echo "Running @visual specs in ${pw_image} (shared netns with ${container}, base http://localhost:8080)..."
  in_playwright_container npx playwright test visual.spec --grep @visual "$@"
else
  # FUNCTIONAL suite — EXCLUDE the pixel-comparison @visual specs (their baselines match
  # the jammy container, not the fonts of a GitHub runner; the dedicated visual job above
  # covers them). The deterministic functional specs (incl. German-overflow) still run at
  # both viewports.
  #
  # Also EXCLUDE @flaky specs by default: these are KNOWN-flaky specs, each tracked by a
  # GitHub issue, quarantined so a nondeterministic test-timing failure can never fail a
  # release build. The nightly regression monitor sets E2E_INCLUDE_FLAKY=1 to run them for
  # ongoing triage (so we can later decide per-issue: fix the test, or it's a real bug).
  grep_invert="@visual"
  if [ "${E2E_INCLUDE_FLAKY:-}" != "1" ]; then
    grep_invert="@visual|@flaky"
  fi
  if [ "${runner}" = "container" ]; then
    where="in ${pw_image} (shared netns with ${container})"
    run_in=(in_playwright_container)
  else
    export PLAYWRIGHT_BASE_URL="http://localhost:${host_port}"
    where="on the host against ${PLAYWRIGHT_BASE_URL}"
    run_in=(command)
    cd "${webapp}"
  fi
  echo "Running Playwright FUNCTIONAL e2e suite in the ${E2E_SHELL-old} shell (excluding ${grep_invert}) ${where}..."
  "${run_in[@]}" npx playwright test --grep-invert "${grep_invert}" "$@"

  # #187 CONTROL GATE. e2e/cleanup-control.spec.ts holds two tests that are SUPPOSED to
  # fail — a body failure surviving a hanging cleanup, and a broken cleanup after a green
  # body going red — so they are skipped by the run above (E2E_CLEANUP_CONTROL unset) and
  # asserted here by OUTCOME instead. Without this, the deferred-cleanup fixture could
  # silently regress to swallowing teardown errors and every suite would still read green.
  # Runs only once the functional suite passed (set -e), against the same live app.
  echo "Verifying the deferred-cleanup control specs (#187)..."
  "${run_in[@]}" node scripts/verify-cleanup-controls.mjs
fi

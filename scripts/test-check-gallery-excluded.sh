#!/usr/bin/env bash
set -euo pipefail

# Companion test for check-gallery-excluded.mjs.
#
# Every case builds a synthetic frontend output under a temp dir. The leak cases are the point:
# each trace the checker looks for is planted ALONE, so losing one of them cannot hide behind
# another. The empty and missing outputs matter as much, because "found nothing" is what a check
# of the wrong directory reports too.

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
checker="$script_dir/check-gallery-excluded.mjs"
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/check-gallery-excluded.XXXXXX")"
trap 'rm -rf "${tmp_dir:?}"' EXIT

clean_output() {
  rm -rf "${tmp_dir:?}/dist"
  mkdir -p "$tmp_dir/dist/assets"
  echo '<!doctype html><script type="module" src="./assets/index-abc.js"></script>' > "$tmp_dir/dist/index.html"
  # The app has a document gallery of its own, which must not be mistaken for this one.
  echo 'const a="/document",b="DocumentGallery";export{a,b}' > "$tmp_dir/dist/assets/index-abc.js"
  echo '.doc-gallery{display:grid}' > "$tmp_dir/dist/assets/index-abc.css"
}

expect() {
  local wanted="$1" label="$2" message="$3"
  shift 3
  local rc=0 output
  output="$(node "$checker" "$@" 2>&1)" || rc=$?
  if [ "$rc" -ne "$wanted" ] || ! grep -qF -- "$message" <<< "$output"; then
    echo "FAIL: $label: expected exit $wanted mentioning '$message', got exit $rc:" >&2
    echo "$output" >&2
    exit 1
  fi
  echo "ok: $label"
}

clean_output
expect 0 "a clean output passes" "no trace" "$tmp_dir/dist"

clean_output
echo 'r.addRoute({path:"/__component-gallery"})' >> "$tmp_dir/dist/assets/index-abc.js"
expect 1 "the route in the entry chunk" "__component-gallery" "$tmp_dir/dist"

clean_output
echo 'export default 1' > "$tmp_dir/dist/assets/ComponentGallery-def.js"
expect 1 "a chunk named after the page" "ComponentGallery-def.js" "$tmp_dir/dist"

clean_output
echo '.x{color:red}' > "$tmp_dir/dist/assets/ComponentGallery-def.css"
expect 1 "a stylesheet named after the page" "ComponentGallery-def.css" "$tmp_dir/dist"

clean_output
echo 'const t="teedy-gallery-only"' > "$tmp_dir/dist/assets/shared-123.js"
expect 1 "the marker inlined in another chunk" "teedy-gallery-only" "$tmp_dir/dist"

clean_output
mkdir -p "$tmp_dir/dist/nested/deeper"
echo '{"id":"teedy-gallery-only"}' > "$tmp_dir/dist/nested/deeper/data.json"
expect 1 "the marker in a nested file of another type" "nested/deeper/data.json" "$tmp_dir/dist"

rm -rf "${tmp_dir:?}/dist"
expect 2 "a missing output" "not a finished frontend build" "$tmp_dir/dist"

mkdir -p "$tmp_dir/dist"
expect 2 "an empty output" "not a finished frontend build" "$tmp_dir/dist"

clean_output
: > "$tmp_dir/dist/assets/index-abc.js"
expect 2 "an output whose scripts are empty" "not a finished frontend build" "$tmp_dir/dist"

expect 2 "no directory given" "usage" ""

# A trace the sources no longer contain would be searched for in vain forever.
clean_output
mkdir -p "$tmp_dir/webapp/src/router" "$tmp_dir/webapp/src/dev/component-gallery"
echo 'path: "/renamed-gallery"' > "$tmp_dir/webapp/src/router/index.ts"
echo 'marker = "teedy-gallery-only"' > "$tmp_dir/webapp/src/dev/component-gallery/fixtures.ts"
expect 2 "a trace that no longer exists in the sources" "no longer contains" "$tmp_dir/dist" "$tmp_dir/webapp"

echo "check-gallery-excluded self-test passed"

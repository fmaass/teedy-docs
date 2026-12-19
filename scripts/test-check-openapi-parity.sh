#!/usr/bin/env bash
# Self-test for check-openapi-parity.mjs. Points the checker at changed copies of the committed
# spec and at synthetic poms, and asserts that it fails on a planted defect and names it. The
# message is asserted too: a checker that crashes also exits 1.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
checker="$script_dir/check-openapi-parity.mjs"
spec="$script_dir/../docs-web/src/main/webapp/public/apidoc/openapi.json"
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/check-openapi-parity.XXXXXX")"
trap 'rm -rf "${tmp_dir:?}"' EXIT

# Copies the spec after running a JavaScript statement on it as `s`.
spec_with() {
  node -e '
    const fs = require("node:fs");
    const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    new Function("s", process.argv[3])(s);
    fs.writeFileSync(process.argv[2], JSON.stringify(s));
  ' "$spec" "$tmp_dir/$1.json" "$2"
  printf '%s' "$tmp_dir/$1.json"
}

pom_with() {
  printf '<project>\n%s\n</project>\n' "$2" > "$tmp_dir/$1.xml"
  printf '%s' "$tmp_dir/$1.xml"
}

failures=0
cases=0

# expect <name> <exit code> <part of the output> <spec> <pom>
expect() {
  cases=$((cases + 1))
  local rc=0 out
  out="$(OPENAPI_SPEC_PATH="$4" OPENAPI_POM_PATH="$5" node "$checker" 2>&1)" || rc=$?
  if [ "$rc" -eq "$2" ] && [[ "$out" == *"$3"* ]]; then
    printf 'ok   %s (exit %d)\n' "$1" "$rc"
  else
    printf 'FAIL %s (want exit %d with "%s", got exit %d)\n%s\n' "$1" "$2" "$3" "$rc" "$out" >&2
    failures=$((failures + 1))
  fi
}

spec_1_2_3="$(spec_with v123 's.info.version = "1.2.3"')"
pom_1_2_3="$(pom_with p123 '<version>1.2.3</version>')"

expect "versions agree" 0 "OpenAPI parity OK" "$spec_1_2_3" "$pom_1_2_3"
expect "spec is behind the pom" 1 \
  'info.version is "1.2.3" in the spec but the project version in pom.xml is "1.2.4"' \
  "$spec_1_2_3" "$(pom_with p124 '<version>1.2.4</version>')"
expect "spec has no version" 1 "info.version is undefined" \
  "$(spec_with none 'delete s.info.version')" "$pom_1_2_3"
expect "pom has no version" 1 "Could not read the project <version>" \
  "$spec_1_2_3" "$(pom_with pnone '<properties/>')"
expect "old version in a pom comment hides no drift" 1 'in pom.xml is "1.2.4"' \
  "$spec_1_2_3" "$(pom_with masked $'<!-- was\n<version>1.2.3</version> -->\n<version>1.2.4</version>')"
expect "a dependency version is not the project version" 0 "OpenAPI parity OK" \
  "$spec_1_2_3" "$(pom_with deps $'<version>1.2.3</version>\n<dependency><version>9.9.9</version></dependency>')"
expect "a parent version before it is not the project version" 1 'in pom.xml is "1.2.4"' \
  "$spec_1_2_3" "$(pom_with parent $'<parent><version>1.2.3</version></parent>\n<version>1.2.4</version>')"
expect "the project version counts after another parent version" 0 "OpenAPI parity OK" \
  "$spec_1_2_3" "$(pom_with parent2 $'<parent><version>1.2.4</version></parent>\n<version>1.2.3</version>')"
expect "a pom with only nested versions has no project version" 1 "Could not read the project <version>" \
  "$spec_1_2_3" "$(pom_with nested '<build><plugins><plugin><version>1.2.3</version></plugin></plugins></build>')"
expect "unclosed element" 1 "Could not read the project <version>" \
  "$spec_1_2_3" "$(pom_with unclosed $'<version>1.2.3</version>\n<properties>')"
expect "unfinished tag" 1 "Could not read the project <version>" \
  "$spec_1_2_3" "$(pom_with unfinished $'<version>1.2.3</version>\n<properties')"
expect "operation missing from the spec" 1 "Missing operation in spec: GET /app" \
  "$(spec_with noapp 's.info.version = "1.2.3"; delete s.paths["/app"].get')" "$pom_1_2_3"

if [ "$failures" -ne 0 ]; then
  printf '*** check-openapi-parity self-test FAILED: %d of %d case(s).\n' "$failures" "$cases" >&2
  exit 1
fi
printf 'check-openapi-parity self-test passed: %d cases.\n' "$cases"

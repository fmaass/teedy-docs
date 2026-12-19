#!/usr/bin/env bash
set -uo pipefail

# Companion test for resolve-image-tags.sh: which container tags a ref may set, given the tags
# that exist in the repository. Every case feeds the real script a synthetic tag list.

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
resolver="$script_dir/resolve-image-tags.sh"
sha="0123456789abcdef0123456789abcdef01234567"
failures=0

# Print the given tag names in `git ls-remote --tags` format.
tag_list() {
  local name
  for name in "$@"; do
    printf '%s\trefs/tags/%s\n' "$sha" "$name"
  done
}

# expect <case> <ref> <tag list> <expected tags, space separated, in order>
expect() {
  local actual rc
  actual="$(bash "$resolver" "$2" <<< "$3" 2>&1)"
  rc=$?
  actual="${actual//$'\n'/ }"
  if [[ "$rc" -ne 0 || "$actual" != "$4" ]]; then
    echo "FAIL: $1: expected '$4' with exit 0, got '$actual' with exit $rc" >&2
    failures=$((failures + 1))
  fi
}

# expect_refusal <case> <ref> <tag list> <text of the error>
expect_refusal() {
  local out err rc
  out="$(bash "$resolver" "$2" <<< "$3" 2>/dev/null)"
  rc=$?
  err="$(bash "$resolver" "$2" <<< "$3" 2>&1 >/dev/null)"
  if [[ "$rc" -ne 1 || -n "$out" || "$err" != *"$4"* ]]; then
    echo "FAIL: $1: expected exit 1, no tags and '$4', got exit $rc, tags '$out', error '$err'" >&2
    failures=$((failures + 1))
  fi
}

expect "main publishes edge only" refs/heads/main "$(tag_list v3.8.10 v3.8.11)" "edge"
expect "main does not depend on the tag list" refs/heads/main "" "edge"

expect "highest final version moves latest, after its own tag" \
  refs/tags/v3.8.11 "$(tag_list v3.8.11 v3.8.2 v3.8.10)" "v3.8.11 latest"
expect "the only final version moves latest" refs/tags/v1.0.0 "$(tag_list v1.0.0)" "v1.0.0 latest"
expect "lower patch version leaves latest alone" \
  refs/tags/v3.8.12 "$(tag_list v3.8.12 v3.9.0)" "v3.8.12"
expect "lower major version leaves latest alone" \
  refs/tags/v3.99.99 "$(tag_list v3.99.99 v4.0.0)" "v3.99.99"

# As text, "v3.10.0" sorts before "v3.9.9".
expect "v3.10.0 is higher than v3.9.9" \
  refs/tags/v3.10.0 "$(tag_list v3.10.0 v3.9.9)" "v3.10.0 latest"
expect "v3.9.9 is lower than v3.10.0" refs/tags/v3.9.9 "$(tag_list v3.10.0 v3.9.9)" "v3.9.9"
expect "v10.0.0 is higher than v9.99.99" \
  refs/tags/v10.0.0 "$(tag_list v10.0.0 v9.99.99)" "v10.0.0 latest"
expect "v3.8.10 is higher than v3.8.9" \
  refs/tags/v3.8.10 "$(tag_list v3.8.10 v3.8.9)" "v3.8.10 latest"

expect "pre-release sets only its own tag" \
  refs/tags/v3.9.0-rc.1 "$(tag_list v3.8.11 v3.9.0-rc.1)" "v3.9.0-rc.1"
expect "pre-release does not depend on the tag list" refs/tags/v3.9.0-rc.1 "" "v3.9.0-rc.1"
expect "a higher pre-release does not hold back the newest final version" \
  refs/tags/v3.8.11 "$(tag_list v3.8.11 v3.9.0-rc.1 v4.0.0-beta.2)" "v3.8.11 latest"

expect "unrelated and malformed tags are ignored" refs/tags/v3.8.11 \
  "$(tag_list v3.8.11 v9 v9.9 v9.9.9.9 v9.9.x v09.1.1 9.9.9 xv9.9.9 vendor-9.9.9 foo/v9.9.9 v9.9.9+b)" \
  "v3.8.11 latest"
# An annotated tag is listed twice; the second line names the commit it points at.
expect "peeled lines of annotated tags are ignored" \
  refs/tags/v3.8.11 "$(tag_list v3.8.11 'v3.8.11^{}' 'v3.8.10^{}')" "v3.8.11 latest"
expect "a tag that is no final version never moves latest" \
  refs/tags/v4.0 "$(tag_list v3.8.11 v4.0)" "v4.0"

expect_refusal "empty list" refs/tags/v3.8.11 "" "no final version"
expect_refusal "unreadable list" refs/tags/v3.8.11 \
  "fatal: could not read refs/tags/v3.8.11" "no final version"
expect_refusal "list without any final version" \
  refs/tags/v3.8.11 "$(tag_list v3.9.0-rc.1 v4.0)" "no final version"
expect_refusal "list without the version being published" \
  refs/tags/v3.8.11 "$(tag_list v3.8.9 v3.8.10)" "does not contain v3.8.11"

for ref in refs/heads/release/3.9 refs/heads/fix/v3.8.11 refs/heads/v3.8.11 refs/pull/1/merge refs/tags/nightly ""; do
  expect_refusal "ref '$ref' publishes nothing" "$ref" "$(tag_list v3.8.11)" "does not publish"
done

if [[ "$failures" -ne 0 ]]; then
  echo "resolve-image-tags self-test: $failures case(s) failed." >&2
  exit 1
fi
echo "resolve-image-tags self-test passed."

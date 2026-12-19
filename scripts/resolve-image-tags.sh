#!/usr/bin/env bash
# Print the container tags that a publishing ref sets, one per line, in the order to set them.
#
#   main                        edge
#   final release tag vX.Y.Z    vX.Y.Z, then latest if no higher final version exists
#   any other v* tag            its own name
#
# Usage: git ls-remote --tags origin | resolve-image-tags.sh <full ref>
#
# `latest` follows the highest final version, not the most recent build, so a fix released on an
# older line does not move it backwards. Without a usable tag list that question has no answer,
# and the script fails instead of guessing. Any other ref is refused: it must not publish.
set -euo pipefail

ref="${1:-}"

if [[ "$ref" == refs/heads/main ]]; then
  echo "edge"
  exit 0
fi
if [[ "$ref" != refs/tags/v* ]]; then
  echo "Ref '$ref' does not publish a container image." >&2
  exit 1
fi

tag="${ref#refs/tags/}"
number='(0|[1-9][0-9]*)'
final="v${number}\.${number}\.${number}"
if [[ ! "$tag" =~ ^${final}$ ]]; then
  echo "$tag"
  exit 0
fi

# Anchored at both ends: pre-releases, peeled `^{}` lines and other tags do not count.
versions="$(sed -nE "s#^[0-9a-f]{40,64}[[:space:]]+refs/tags/(${final})\$#\1#p")"
if [[ -z "$versions" ]]; then
  echo "The remote tag list contains no final version; cannot decide whether $tag is the newest." >&2
  exit 1
fi
if ! grep -qxF -- "$tag" <<< "$versions"; then
  echo "The remote tag list does not contain $tag; refusing to decide from an incomplete list." >&2
  exit 1
fi

# Compare the three parts as numbers: as text, v3.10.0 would sort before v3.9.9.
highest="$(sort -t. -k1.2,1n -k2,2n -k3,3n <<< "$versions" | tail -n 1)"
echo "$tag"
if [[ "$tag" == "$highest" ]]; then
  echo "latest"
fi

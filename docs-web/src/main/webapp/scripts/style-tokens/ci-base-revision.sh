#!/usr/bin/env bash
#
# Prints the revision the style baseline is compared with in a workflow run, after fetching it.
#
#   push to main   the revision main pointed to before the push
#   anything else  the merge base of the checked-out commit and origin/main. A pull request is
#                  checked out as its merge commit, so this is the main it was merged with. A
#                  tag or a manual run on main itself is its own merge base: nothing can have
#                  grown, and the push that brought the commit to main was compared already.
#
# The checkout is shallow, so neither revision is there yet. Any failure exits non-zero
# without printing a revision.
set -euo pipefail

git_shallow="$(git rev-parse --is-shallow-repository)"

if [ "${GITHUB_EVENT_NAME:?}" = push ] && [ "${GITHUB_REF:?}" = refs/heads/main ]; then
  base="${PUSH_BEFORE:-}"
  if ! [[ "$base" =~ ^[0-9a-f]{40,64}$ ]] || [[ "$base" =~ ^0+$ ]]; then
    echo "style baseline: the push to main names no previous revision (PUSH_BEFORE='$base')" >&2
    exit 1
  fi
  depth=()
  [ "$git_shallow" = true ] && depth=(--depth=1)
  git fetch --quiet --no-tags "${depth[@]}" origin "$base" >&2
else
  # A merge base needs the history of both sides, not just the two tips.
  depth=()
  [ "$git_shallow" = true ] && depth=(--unshallow)
  git fetch --quiet --no-tags "${depth[@]}" origin "+refs/heads/main:refs/remotes/origin/main" >&2
  base="$(git merge-base HEAD refs/remotes/origin/main)"
fi

git rev-parse --verify "${base}^{commit}"

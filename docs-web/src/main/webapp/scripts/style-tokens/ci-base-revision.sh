#!/usr/bin/env bash
#
# Prints the revision the style baseline is compared with in a workflow run, after fetching it.
# The lines are main and the release/* branches; main may lack a baseline a release line has,
# so the line a change belongs to matters.
#
#   pull request     the merge base with the target branch. A pull request is checked out as
#                    its merge commit, so this is the target it was merged with.
#   push to a line   the revision the line pointed to before the push
#   anything else    the nearest revision that is on a line: where a branch, or a line pushed
#                    for the first time, left the others.
#
# The checks that count are those of pull requests and of pushes to a line. Runs without a
# target branch (a push to a topic branch, a tag, a manual run, a local run of the check) pick
# one merge base, even where main and a release line each offer one, and are early feedback
# only. On a commit that is already on a line they compare it with itself, and pass.
#
# The checkout is shallow, so none of these is there yet. Afterwards the origin/* refs of all
# lines exist and show them as they were before the push; the check needs them to find where the
# first baseline of main came from. Any failure exits non-zero without printing a revision.
set -euo pipefail

TRACKED='refs/remotes/origin'
pushed=''
before=''
if [ "${GITHUB_EVENT_NAME:?}" = push ]; then
  case "${GITHUB_REF:?}" in
    refs/heads/main | refs/heads/release/*)
      pushed="$TRACKED/${GITHUB_REF#refs/heads/}"
      before="${PUSH_BEFORE:-}"
      if [[ "$before" =~ ^0+$ ]] && [ "$pushed" != "$TRACKED/main" ]; then
        before=''
      elif ! [[ "$before" =~ ^[0-9a-f]{40,64}$ ]] || [[ "$before" =~ ^0+$ ]]; then
        echo "style baseline: the push to $GITHUB_REF names no previous revision (PUSH_BEFORE='$before')" >&2
        exit 1
      fi
      ;;
  esac
fi

# A merge base needs the history of both sides, not just the two tips.
fetch=(--quiet --no-tags)
[ "$(git rev-parse --is-shallow-repository)" = true ] && fetch+=(--unshallow)
git fetch "${fetch[@]}" origin "+refs/heads/main:$TRACKED/main" "+refs/heads/release/*:$TRACKED/release/*" ${before:+"$before"} >&2

if [ -n "$pushed" ]; then
  # Left at the pushed revision, the line would be a base for itself.
  if [ -n "$before" ]; then git update-ref "$pushed" "$before"; else git update-ref -d "$pushed"; fi
fi

if [ -n "$before" ]; then
  base="$before"
elif [ "$GITHUB_EVENT_NAME" = pull_request ]; then
  base="$(git merge-base HEAD "$TRACKED/${GITHUB_BASE_REF:?}")"
else
  refs="$(git for-each-ref --format='%(refname)' "$TRACKED/main" "$TRACKED/release/")"
  # With several commits git takes the best base among all of them.
  # shellcheck disable=SC2086
  base="$(git merge-base HEAD $refs)"
fi

git rev-parse --verify "${base}^{commit}"

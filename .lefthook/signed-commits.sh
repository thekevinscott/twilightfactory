#!/usr/bin/env bash
# This repo's ruleset rejects unsigned commits, so catch them before they reach a pull request (#1270).
set -euo pipefail
# Run main's copy, so a branch that edits this file can't loosen the check for its own push.
# <FLAG:3> Falls back to this copy only while origin/main has none, so this file's first push isn't blocked.
if [ -z "${SIGNED_COMMITS_FROM_MAIN:-}" ] && main=$(git show origin/main:.lefthook/signed-commits.sh 2>/dev/null); then
  SIGNED_COMMITS_FROM_MAIN=1 exec bash -c "$main"
fi
zero=0000000000000000000000000000000000000000
unsigned=""
while read -r _local_ref local_sha _remote_ref _remote_sha; do
  if [ "$local_sha" = "$zero" ]; then continue; fi
  found=$(git log --format='%H %G? %s' "$local_sha" --not --remotes | grep -v '^[0-9a-f]* G ' || true)
  if [ -n "$found" ]; then unsigned+="$found"$'\n'; fi
done
if [ -n "$unsigned" ]; then
  echo "Push rejected: this repo requires signed commits. Unsigned or unverified:" >&2
  printf %s "$unsigned" >&2
  exit 1
fi

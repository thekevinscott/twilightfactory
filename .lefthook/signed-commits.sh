#!/usr/bin/env bash
# This repo's ruleset rejects unsigned commits, so catch them before they reach a pull request (#1270).
set -euo pipefail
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

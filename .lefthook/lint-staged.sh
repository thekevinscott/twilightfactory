#!/usr/bin/env bash
# During a merge, lint only the files this branch changes. Train merges skip the hook, so files from the other side may break a rule (#1979).
files=("$@")
if merge_head=$(git rev-parse -q --verify MERGE_HEAD); then
  mapfile -t own < <(git diff --name-only "$merge_head...HEAD")
  kept=()
  for file in "${files[@]}"; do
    for mine in "${own[@]}"; do
      if [[ "$file" == "$mine" ]]; then
        kept+=("$file")
        break
      fi
    done
  done
  files=("${kept[@]}")
fi
if [[ ${#files[@]} -eq 0 ]]; then
  exit 0
fi
exec node_modules/.bin/biome check --write --no-errors-on-unmatched --files-ignore-unknown=true "${files[@]}"

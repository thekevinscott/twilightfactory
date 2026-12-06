#!/usr/bin/env bash
# Resets the QA sandbox (default thekevinbot/sample-repo) from this seed: main's files, labels, settings and the
# required "Main is green" check. Closes its open pull requests and issues. Re-run it any time to start over.
# Usage: agents/qa/sample-repo/apply.sh [owner/repo]
set -euo pipefail
repo=${1:-thekevinbot/sample-repo}
here=$(cd "$(dirname "$0")" && pwd)
root=$(git -C "$here" rev-parse --show-toplevel)
source_sha=$(git -C "$root" rev-parse --short HEAD)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for pr in $(gh pr list --repo "$repo" --state open --limit 200 --json number --jq '.[].number'); do
  gh pr close "$pr" --repo "$repo" --delete-branch --comment "Sandbox reset."
done
for issue in $(gh issue list --repo "$repo" --state open --limit 200 --json number --jq '.[].number'); do
  gh issue close "$issue" --repo "$repo" --comment "Sandbox reset."
done

# A new commit on main, not a force push: tf and the gate read main's history.
git clone --quiet "git@github.com:$repo.git" "$work/repo"
cd "$work/repo"
git checkout --quiet -B main
git rm -rq --ignore-unmatch .
cp -a "$here/seed/." .
# The gate's script comes from tf itself, so the sandbox runs the current gate.
mkdir -p .github/scripts
cp "$root/.github/scripts/main-is-green.mjs" .github/scripts/main-is-green.mjs
git add -A
if git diff --cached --quiet; then
  echo "main already matches the seed."
else
  git commit --quiet -m "Reset from twilightfactory $source_sha"
  git push --quiet origin main
fi

node -e 'for (const l of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))) console.log([l.name, l.color, l.description].join("\t"))' \
  "$here/labels.json" |
  while IFS=$'\t' read -r name color description; do
    gh label create "$name" --repo "$repo" --color "$color" --description "$description" --force
  done

gh api --silent -X PATCH "repos/$repo" \
  -F allow_auto_merge=true -F allow_merge_commit=true -F delete_branch_on_merge=true

gh api --silent -X PUT "repos/$repo/branches/main/protection" --input - <<'JSON'
{
  "required_status_checks": { "strict": false, "contexts": ["Main is green"] },
  "enforce_admins": false,
  "required_pull_request_reviews": null,
  "restrictions": null
}
JSON

echo "Reset $repo from twilightfactory $source_sha."

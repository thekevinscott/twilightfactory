#!/usr/bin/env bash
# Puts a pre-push hook of this repo's own in front of lefthook's, so a branch whose lefthook.yml drops
# the pre-push entry still gets origin/main's signed-commit check (#1288). `just install` runs it after `lefthook install`.
set -euo pipefail
hooks=$(git rev-parse --git-path hooks)
mkdir -p "$hooks"
marker="# signed-commits pre-push (#1288)"
if [ -f "$hooks/pre-push" ] && ! grep -qF "$marker" "$hooks/pre-push"; then
  mv "$hooks/pre-push" "$hooks/pre-push.lefthook"
fi
# lefthook renames a hook it didn't write to pre-push.old; that copy is ours from the last install.
if [ -f "$hooks/pre-push.old" ] && grep -qF "$marker" "$hooks/pre-push.old"; then
  rm -f "$hooks/pre-push.old"
fi
cat >"$hooks/pre-push" <<HOOK
#!/usr/bin/env bash
$marker
set -euo pipefail
refs=\$(mktemp)
trap 'rm -f "\$refs"' EXIT
cat >"\$refs"
# <FLAG:3> Skips the check only while origin/main has no copy of it.
if check=\$(git show origin/main:.lefthook/signed-commits.sh 2>/dev/null); then
  SIGNED_COMMITS_FROM_MAIN=1 bash -c "\$check" <"\$refs"
fi
lefthook="\$(dirname "\$0")/pre-push.lefthook"
if [ -x "\$lefthook" ]; then
  "\$lefthook" "\$@" <"\$refs"
fi
HOOK
chmod +x "$hooks/pre-push"

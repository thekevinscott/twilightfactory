#!/usr/bin/env bash
# Puts a pre-push hook of this repo's own in front of lefthook's, so a branch whose lefthook.yml drops
# the pre-push entry still gets origin/main's signed-commit check (#1288). `just install` runs it after `lefthook install`.
# The hook lives in hooks-tf, set as core.hooksPath: lefthook skips its hook sync while core.hooksPath is set,
# so a branch's lefthook run can't put its own pre-push in place of this one (#1306).
set -euo pipefail
common=$(git rev-parse --path-format=absolute --git-common-dir)
lefthook_hooks="$common/hooks"
hooks="$common/hooks-tf"
marker="# signed-commits pre-push (#1288)"
# Left over from installs before #1306, when this hook sat in lefthook's own directory.
if [ -f "$lefthook_hooks/pre-push.lefthook" ]; then
  rm -f "$lefthook_hooks/pre-push.lefthook"
fi
for old in "$lefthook_hooks/pre-push" "$lefthook_hooks/pre-push.old"; do
  if [ -f "$old" ] && grep -qF "$marker" "$old"; then
    rm -f "$old"
  fi
done
mkdir -p "$hooks"
# Also clears regular files: a lefthook install run while hooks-tf is core.hooksPath writes its hooks here (#2309).
find "$hooks" -mindepth 1 -maxdepth 1 ! -type d ! -name pre-push -delete
for hook in "$lefthook_hooks"/*; do
  name=$(basename "$hook")
  case "$name" in
  *.sample | *.old | pre-push) ;;
  *) ln -s "$hook" "$hooks/$name" ;;
  esac
done
# Written aside and moved in, so a push from another worktree meanwhile still finds the hook.
cat >"$hooks/pre-push.new" <<HOOK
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
lefthook="$lefthook_hooks/pre-push"
if [ -x "\$lefthook" ]; then
  "\$lefthook" "\$@" <"\$refs"
fi
HOOK
chmod +x "$hooks/pre-push.new"
mv "$hooks/pre-push.new" "$hooks/pre-push"
git config core.hooksPath "$hooks"

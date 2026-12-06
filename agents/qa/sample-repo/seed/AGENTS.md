# Agents

A sandbox that twilight factory (`tf`) runs on for QA. It is reset from `agents/qa/sample-repo/` in thekevinscott/twilightfactory, so anything here can be wiped.

Merge by default: pull requests merge without review and without waiting for tests. Tests run on `main` after the merge, when tf dispatches `tests.yml`. A failed run gets an issue labeled `red`, and tf's fixer fixes forward.

## Red/green

1. Write the failing test first.
2. Run only that test and watch it fail on its assertion: `pnpm test -t '<name>'`.
3. Commit the spec alone. End the commit body with a `Red:` section that quotes the failure.
4. Commit the fix after it. Don't run the suite: the run on `main` is the green check.

## Pull requests

The one required check is "Main is green". It fails every pull request while the last tests run on `main` failed, unless the pull request is labeled `run-ci`; then its own tests run decides.

## Worktrees

Work on issue N happens in `.worktrees/issue-<N>` on branch `issue-<N>`.

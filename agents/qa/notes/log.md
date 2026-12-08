# QA log

## 2026-12-07 (night run)

Setup: fresh clone in `/tmp/claude/qa-0312/sample-repo`, `tf` in tmux window `qa-tf`. The first start rebuilds tf (pnpm install, wireit) and asks Claude Code to trust the folder: Down, Enter.

Found:

- The main machine hangs on its first GO. Dispatch through the GitHub App client never settles, so there are no tests runs and no failing-main issues, and the journal has no `main:` line. tf's own loop has the same silence since 17:15. Filed as `main-tick-hangs-on-app-dispatch`.
- A closed issue stays open in the pane for about 2.5 min. The loop sees the close in seconds. Filed as `closed-issue-lingers-in-pane`.
- The seed's `tests.yml` failed in `actions/setup-node@v5`: "Dependencies lock file is not found". v5 caches pnpm on its own when `packageManager` is set. Fixed in the seed with `package-manager-cache: false`.

Worked well: a conflicting PR (#7) got its pr agent in about 13s. The agent merged main correctly, and the PR merged about 50s after it opened.

Ideas for next time:

- `tf state --json` is a cheap truth check for what the pane draws.
- `journalctl --user -u tf-run-thekevinbot-sample-repo -o cat`: look for a `main:` line after every start. Its absence means the main machine is stuck.
- PRs with no linked issue have no row in the pane. That is by design (`pane-issues.ts` drops `pull_request`).
- Not tried yet: a comment on a PR, a draft closed by hand, a branch pushed under a running agent, and auto-pickup on.

Reset the sample repo with `apply.sh` after the seed fix. Its tests then passed on main: run 47980962866, dispatched by hand because tf hung.

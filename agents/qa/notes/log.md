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

## 2026-12-09 (night run)

Setup: fresh clone in `/tmp/claude/qa-1209/sample-repo`, tf in tmux window `qa-tf`. Trust prompt again: Down, Enter. tf restarted itself three times ("tf: exiting: its code changed") as main moved under it. That is expected.

Found:

- A comment on an issue while its agent runs is dropped. The agent delivers, the PR merges and closes the issue, and nothing restarts (#16 → PR #17). Filed as `issue-comment-during-agent-run-dropped`.
- A branch pushed under a fresh agent is logged as "merged into main". `worktrees.ts` `done` checks the local branch, not `origin/<branch>`. Filed as `false-merged-into-main-notice`.
- The QA guard matches `sample-repo` anywhere in the command text. Filed as `qa-guard-matches-sample-repo-anywhere`.

Worked well:

- Closed-issue lag is now at most one minute-tick, down from 2.5 min. The loop sees the close in about 3s, and the pane redraws on the next `changed: issues`.
- Closing an issue mid-run stopped its agent in under a second and removed the worktree.
- Auto-pickup started an agent in about 20s. `icebox` issues get no agent and no pane row, by design.
- A reopened issue got a fresh agent in about 40s.
- A branch pushed under an agent was merged in, so nothing was lost.
- A comment on a hand-made PR started its agent 6s later. Its commit landed before the merge.
- Drafts are marked ready within about 5s, by design (#1233). So "draft closed by hand" can't be staged unless tf is down.
- An issue opened with `claim` waits for the minute tick. Only `issues.labeled` starts an agent at once.

Gotchas:

- The guard refuses a push unless the command text says `sample-repo`. Use `git -C <clone>` and push to the full `git@github.com:thekevinbot/sample-repo.git` URL. A plain push to `origin main` from a scratch clone was refused, so I staged no failing main tonight.
- The guard also reads heredoc text, so a Bash heredoc that mentions a push is refused. Use Edit for notes.
- `gh` on thekevinscott/twilightfactory is refused, even read-only.
- I did not run `apply.sh`. Main has extra QA functions and `docs/qa-under.md`, but its tests are green (run 48220760058).

Next time: a failing main, pushed with the `git -C` form. A conflict on an issue PR while its agent works. Comments on an issue whose PR is still open.

## 2026-12-09 (second run, 22:00 local)

Setup: fresh clone in `/tmp/claude/qa-1209b/sample-repo`, scratch clone beside it for pushes to main. Trust prompt again: Down, then Enter twice (the first Enter came too fast). Stop with `systemctl --user stop tf-run-thekevinbot-sample-repo.service`, then kill the window.

Found:

- tf's own main Claude Code session resolved PR #23's conflict itself and ran `git push` and `gh`, racing the pr agent tf started on the same worktree. tf then posted "The agent finished with no commits and nothing to say." on the PR. Filed as `main-session-resolves-pr-conflict-itself`. Seen once in three hand-backs. The session transcript is at `~/.claude/projects/-tmp-claude-<clone path>/<session>.jsonl`, with subagents under `<session>/subagents/`. That is where to look when a commit appears from nowhere.

Worked well:

- Failing main, pushed with `git -C <clone> push git@github.com:thekevinbot/sample-repo.git main`: GO in 9s, pane showed "failing" 6s after the run ended. No fixer, no issue, by design without trains.
- Conflict on an issue PR: pr agent started 13s after the PR opened. PR merged about 90s later.
- A comment on an issue whose PR was open restarted the issue agent in 26s. The new commits reached the PR about 60s after the comment.
- A PR closed by hand: tf reset the branch, restarted the agent and opened a new PR (#29) in about 2 min, as the issue README says (#1115).
- Title edit showed in the pane after one tick (60s). `x` in the pane closes the issue on GitHub at once, but its row stays for about 44s.
- Up from an empty prompt focuses the pane, Enter opens the issue, Esc goes back.

Not filed, minor:

- The header says "tests running" while the Tests run is still queued (seen for 50s+).
- The sample repo's "Main is green" check passed on PR #25 while main's newest commit was failing but not yet tested, so #25 merged onto a failing main. That is the seed workflow, not tf.

Gotchas: `cd` into an agent worktree makes the guard treat you as a `tf-worker` and refuse the command. Use absolute paths. `$(...)` in any command is refused.

Next time: auto-pickup on with several issues at once; a human push to an issue PR branch after it opens; the pane's `a` key to start an agent; the release cell.

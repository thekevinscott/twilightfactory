# tests-coverage log

## 2026-12-08

All ten gaps in review `41325cbd` (issue #1533) have specs on main now. Don't file them again.

Filed this run:

- one pull request's tick failing stops the others (`pull-request-tick.ts:228`)
- main input deadline, 60s (`current-state.ts:97`); review `d752fdee` flagged it but no issue existed
- tests_due 30s timeout (`tests-due.ts:96`)
- sweep's `unpushed commits` keep (`worktrees.ts:67`)
- blocked COMMENT pushes `blocked = true` before GitHub's poll (`issue-machines.ts:142`)
- one scheduled agent failing stops the others (`scheduled-agents.ts:170`)
- cron read in UTC (`scheduled.ts:30`)

Checked and covered: #1375 clean merge, agent-* sweep skip, #1548 deliver-before-restart, #1382 landed branch, worktree_setup failure, 3 and 6 tries, refused push, offline push.

Ideas for next time:

- grep thrown-error strings in `src/` against `tests/`. Zero hits is a good lead. This run's leads were `no answer from GitHub` and `not held:`.
- Specs that pass `onError: throw` never test isolation between items. Look for other per-item loops: issue machines' `tick`, `agents.tend`.
- Not yet read: `mod/hooks/*` (keys, agent-requests), `active-session.ts`, `review-server.ts`, `.github/scripts/`.

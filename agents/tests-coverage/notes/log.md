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

## 2026-12-09

Read the train path: `train.ts`, `fix-train.ts`, `held-culprit.ts`, `train-suspects.ts`, `pull-request-train.ts`.

Filed this run:

- open fix train deleted once its members push (`train.ts:111`)
- held culprit released on its agent's push (`held-culprit.ts:37`)
- failed multi-member fix train splits again at tick level (`train.ts:120`)
- fix train behind main rebuilt at tick level (`train.ts:117`)
- train body "Left out" written and read back (`train.ts:29`)
- culprit agent not restarted after it commented (`pull-request-train.ts:40`)

Key fact: no spec puts an open `train-fix-*` pull request in the fake GitHub's open pulls, so `tickFixTrain` never runs in a spec. Once that lands, recheck.

Ideas for next time:

- `trainTick`'s fix-train loop (`train.ts:208`) has no per-item isolation; one throwing fix train stops the rest. Same shape as the per-item loops filed 12-08. Not filed yet.
- `buildFixTrain` swallows every merge failure as a conflict, unlike `build` (#1905). A signer failure empties the fix train, which then gets deleted. Worth a look.
- Still not read: `mod/hooks/*`, `active-session.ts`, `review-server.ts`, `.github/scripts/`.

# Refactor notes

## 2026-12-08

- Total 3059 over 710 functions.
- Filed: lookup table for issue webhook actions in `packages/gh/src/issue-watchers.ts` (-5).
- Skipped `packages/state-machines/issue/src/index.ts:23`: a state machine; its branches are the design.
- Setup: the worktree's `packages/twilight-factory/node_modules` lacked `diff` and `marked`, so `just test` failed at build. `pnpm install` in that package fixed it (`--frozen-lockfile` refused). `just typecheck` in `packages/gh` needed `@octokit/auth-oauth-device`; `pnpm install` there fixed it.
- No spec drives the `issues` webhook mapping directly; `tests/specs/gh/{subscriptions,event-streams}.test.ts` are the nearest.

## 2026-12-09

- Total 3587 over 837 functions.
- Filed: `run && inProgress` -> `inProgress` in `current-state.ts` decide (-1); `listed && statuses` -> `statuses` in mod `register.tsx` readGithub (-1).
- Dead exports with no branches (e.g. gh `statuses.ts` red-issue marks, `markedRedIssues`, `testsDispatchedAt`, `closeDoneEpics`, `newestRunOn`, mod `focusRow`, `ensureDetachedWorktree`) score 0 or 1, so cutting them doesn't move the total. Not findings by the measure.
- Skipped mod `format.ts` `label` fallback for loops that send no label (#658): mod specs still feed `main` without `label` (`tf-mod-stale-state`, `tf-mod-run-progress`).
- `pr-pane.ts`, `issue-view.ts` under `src/` are the Pi screen, kept on purpose.
- Setup: `pnpm install` in `packages/state-machines/train` and `packages/twilight-factory` (sandbox off) fixed `tsc: not found` and the missing `twilight-train-machine` link.

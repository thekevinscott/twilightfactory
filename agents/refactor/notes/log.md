# Refactor notes

## 2026-12-08

- Total 3059 over 710 functions.
- Filed: lookup table for issue webhook actions in `packages/gh/src/issue-watchers.ts` (-5).
- Skipped `packages/state-machines/issue/src/index.ts:23`: a state machine; its branches are the design.
- Setup: the worktree's `packages/twilight-factory/node_modules` lacked `diff` and `marked`, so `just test` failed at build. `pnpm install` in that package fixed it (`--frozen-lockfile` refused). `just typecheck` in `packages/gh` needed `@octokit/auth-oauth-device`; `pnpm install` there fixed it.
- No spec drives the `issues` webhook mapping directly; `tests/specs/gh/{subscriptions,event-streams}.test.ts` are the nearest.

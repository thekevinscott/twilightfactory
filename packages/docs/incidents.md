# Incidents

Each entry is a failure seen in a live run of tf. A spec written for one names it in its test options with `incident('<id>')` from [tests/incidents.ts](https://github.com/thekevinscott/twilightfactory/blob/main/tests/incidents.ts), which puts the id, when it was observed and a link to its entry here in the test's `meta`. Times are EST.

## 2026-12-07-main-hung-on-first-go

Observed: 2026-12-07T16:51:00-05:00, until 22:47 that day.

tf's main machine deadlocked on its first GO. Its dispatch through the GitHub App client fell back to the user token after a 403, and that fallback waited on itself and never settled. For six hours tf dispatched no tests on `main` and filed no issue for a failing run. The fix is #1574. The deadline spec that keeps a hang like it from going unseen is in #1683.

Specs:

- `tests/specs/twilight-factory/run/app-denied.test.ts`
- `packages/gh/tests/app.test.ts`

## 2026-12-08-fix-agent-not-restarted

Observed: 2026-12-08T00:48:00-05:00, until 07:16 that day.

The agent on the pull request fixing a failing `main` ended with "Nothing to change", and nothing started it again. `main` stayed failing with its fix stalled for six and a half hours. The specs are in #1678.

Specs: none yet; #1678 adds them.

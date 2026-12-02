# Main is green

The one required check on PRs. It runs in GitHub Actions, not in tf. Code: `decide` and `lastTestedRun` in `.github/scripts/main-is-green.mjs`; workflows `.github/workflows/main-is-green.yml`, `recheck-blocked.yml`, `recheck-run-ci.yml`.

## Inputs

| Input | Read from |
| --- | --- |
| `optedIn` | the PR has the `run-ci` label, read fresh (`GET /issues/<pr>/labels`) |
| `ownRun` | newest `tests.yml` run on the PR's head sha |
| `mainRun` | newest completed `tests.yml` run on `main` that is green or red; a cancelled run whose job hit its timeout counts as `timed_out`, other cancelled or skipped runs are passed over |

Red means `failure` or `timed_out`, the same rule as `packages/gh`. A repo with no `tests.yml` passes.

## States

With `run-ci`:

1. No `ownRun`: fail, and dispatch `tests.yml` (plain) on the PR's branch.
2. `ownRun` not completed: fail, waiting on it.
3. `ownRun` succeeded: pass.
4. Otherwise: fail, this head is red.

Without `run-ci`:

1. No `mainRun`, or it is not red: pass.
2. Otherwise: fail, main is red.

## When it runs

- `main-is-green.yml`: on a PR opened, pushed to, reopened, labeled or unlabeled.
- `recheck-blocked.yml`: when a `Tests` run on `main` succeeds, reruns the failed check on every open PR's head.
- `recheck-run-ci.yml`: dispatched by a branch `tests.yml` run as its last job; once that run completes, reruns the failed check on its head.

tf adds `run-ci` to PRs that close an open red issue ([red-fixer.md](red-fixer.md)).

# Release

Decides whether a release is due and creates one when Kevin confirms. Code: `packages/twilight-factory/src/release.ts` (`releaseCheck`, `warrantsRelease`, `confirmRelease`); `releaseCandidate`, `createRelease` in `packages/gh/src/releases.ts`. Checked after the main state on each refresh.

## Inputs

| Input | Read from |
| --- | --- |
| last completed run | newest completed `tests.yml` run on `main` |
| latest tag | the latest release's tag (`GET /releases/latest`) |
| changes since | compare from that tag to the run's head: commit count and changed files |

## Candidate states

The last check is kept in memory until the next refresh.

- **checking**: no check yet.
- **error**: the check failed.
- **not green**: the last completed run did not succeed.
- **nothing to ship**: every changed file since the tag is under `tests/`, `docs/`, `.github/`, or ends in `.md`.
- **due**: no release yet, or any other file changed. What warrants a release is not settled (#179).

## Transitions

- Each refresh: recompute the candidate. The button reads `release due` only in **due**.
- Enter on the button in **due**: confirm, then create release `v<YYYY.MM.DD>-<short sha>` at the last green commit with generated notes.
- Enter in any other state: a notice saying why not.

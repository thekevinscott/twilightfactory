# Pull request events

What tf does about open PRs, and when a PR closes. Polls only; webhooks need a registered hook or a smee channel. Code: `eventSource` in `packages/gh/src/events.ts`; `pullRequestClosed`, `autoMergeOpen`, `enableAutoMerge` in `packages/gh/src/pull-requests.ts`; reactions in `pullRequestEvents` in `packages/twilight-factory/src/extension.ts`; `spec-reviewer.ts`; `worktrees.ts`. Conflicts are in [conflicts.md](conflicts.md).

## Inputs

| Input | Read from |
| --- | --- |
| open PRs | `GET /pulls?state=open`, every refresh, with `draft` and `auto_merge` |
| recent PRs | `GET /pulls?state=all&sort=updated`, every poll (`poll_ms`, default a minute), paging back to the last successful poll |
| changed files | `GET /pulls/<n>/files`, on merge |
| PR body | `GET /pulls/<n>`, on merge, for issue links |

## Event source

- The first poll after a start fires nothing. Changes made while tf was not running are missed.
- Later polls fire `pull_request.closed` for PRs closed since the last poll.
- Events are deduped by key in memory (last 10,000) and handled one at a time.

## Auto-merge

Every refresh, not an event: each open PR that is not a draft and has no auto-merge gets it (merge commit), so one opened while tf was down gets it too. A PR GitHub calls clean is merged at once. A failure is shown once per tf session and tried again on the next refresh. Turning auto-merge off by hand does not last while tf runs.

## Reactions

- **closed**:
  1. If merged: fast-forward the main checkout (`pullMain`), then run `after_pull` from the config if it is set. Skipped when the checkout is not on `main` or has uncommitted changes.
  2. Sweep worktrees ([worktree-sweep.md](worktree-sweep.md)).
  3. If merged and it modified or deleted an existing file under `tests/specs/`: start the spec reviewer with the files and the issues its body links (`fixes`, `closes`, `resolves`, `refs`). It judges each changed assertion against the issues and either comments or files an issue. It never pushes.
  4. The pane fades the PR's issue out ([pr-pane.md](pr-pane.md)).

Each reaction's lines go out as notices. A notice that starts with `#N` attaches to N and the issues N closes in the pane; the rest go to chat.

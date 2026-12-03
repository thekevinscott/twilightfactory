# Pull request events

What tf does about open PRs, and about PRs that closed. Polls only; webhooks need a registered hook or a smee channel. Each pass reruns when an input it reads changes, through the ETag watches of [listeners.md](listeners.md), and once at start. Nothing runs on a clock of its own (#670). Code: `autoMergeOpen`, `enableAutoMerge` in `packages/gh/src/pull-requests.ts`; `packages/twilight-factory/src/pull-request-events.ts`; `spec-reviewer.ts`; `worktrees.ts`. Conflicts are in [conflicts.md](conflicts.md).

## Inputs

| Input | Read from |
| --- | --- |
| open PRs | `GET /pulls?state=open`, every refresh, with `draft` and `auto_merge` |
| recent PRs | `GET /pulls?state=all&sort=updated&direction=desc&per_page=100`, watched every `watch_ms`; a change reruns the pass |
| main's head | `GET /commits/HEAD`, watched every `watch_ms`; a change reruns the pass |
| changed files | `GET /pulls/<n>/files`, each pass, for each PR merged in the last 24 hours, with ETags |
| PR comments | `GET /issues/<n>/comments`, for each of those that changed specs |

## Auto-merge

Every refresh: each open PR that is not a draft and has no auto-merge gets it (merge commit), so one opened while tf was down gets it too. A PR GitHub calls clean is merged at once. A failure is shown once per tf session and tried again on the next refresh. Turning auto-merge off by hand does not last while tf runs.

## Closed PRs

At start, and whenever the recent PRs or main's head change, a pass over the recent PRs. It reacts to what they say now, so a PR that merged while tf was down counts the same as one that merged a second ago. One pass runs at a time; a change during a pass folds into one more pass after it. A worktree kept for uncommitted changes or a running process is checked again on the next change, not on a clock.

1. Fast-forward the main checkout (`pullMain`), then run `after_pull` from the config if it is set. Skipped when the checkout is not on `main` or has uncommitted changes. Runs whether or not a PR merged, so a main that fell behind while tf was down catches up.
2. Sweep worktrees ([worktree-sweep.md](worktree-sweep.md)).
3. For each PR merged in the last 24 hours that modified or deleted an existing file under `tests/specs/`, and has no comment with `<!-- tf:spec-review -->` or starting `Spec review:`: tf comments the marker on the PR, then starts the spec reviewer with the files and the issues its body links (`fixes`, `closes`, `resolves`, `refs`). The marker keeps later passes and restarts from starting another. The reviewer judges each changed assertion against the issues and either comments or files an issue. It never pushes. A PR that merged more than 24 hours before tf saw it is not reviewed. The Claude Code mod runs this step as `tf spec-reviews` at session start and on each `main:` or `changed:` line in the loop's journal, not on a clock (#741).

The pane fades closed issues out on its own, from the issue list ([pr-pane.md](pr-pane.md)).

When `after_pull` ran and finished, and tf's code on disk (its `dist/` and the `dist/` of `twilight-gh` and `main-state-machine`) hashes differently from the code tf runs, tf says `reloading: its code changed` and runs Pi's reload (`/tf-reload`), after the chat's turn ends if one is running. The reload loads the new code in the same process and the same Pi session, so the chat stays and agents keep running; only screen state (selection, scroll, pane height) starts fresh (#464).

The same reload follows any rebuild, not only `after_pull`'s: once a second tf hashes that code, and when a new hash holds for three checks in a row, with every one of those `dist/` folders holding code, it reloads. So a local build to preview a change shows without `/tf-reload` (#501).

Each pass's lines go out as notices. A line the previous pass also had is not shown again, so a worktree kept for the same reason is reported once. A notice that starts with `#N` attaches to N and the issues N closes in the pane; the rest go to chat. A spec reviewer that could not start says so in chat and is tried again on the next pass.

## State

None stored. The marker comment on GitHub records that a spec review started. The shown lines are screen-only.

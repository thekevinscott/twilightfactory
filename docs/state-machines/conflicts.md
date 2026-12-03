# Conflicts

Finds open PRs that conflict with their base and starts the conflict resolver on each, once per pushed head. Code: `openMergeability` in `packages/gh/src/pull-requests.ts`; `conflictPass` in `packages/twilight-factory/src/conflicts.ts`; `conflict-resolver.ts` (agent prompt, `conflictedIssues`); wiring in `pull-request-events.ts` (`pullRequestEvents`) and `extension.ts` (`startResolver`).

## Inputs

| Input | Read from |
| --- | --- |
| open PRs | `GET /pulls?state=open`, each pass, with ETags |
| mergeability | `GET /pulls/<n>` for each open non-draft PR, each pass, with ETags |
| tried heads | the PR's comments, for `<!-- tf:conflict-resolver <head sha> -->` |

## When a pass runs

At start, when the open PR list or main's head changes (watched every `watch_ms`, [listeners.md](listeners.md)), and on GH's `pull_request.conflicted` event. No GitHub event says a PR became conflicted, and GitHub computes mergeability some time after main moves, so `packages/gh` polls mergeability every `poll_ms` and fires that event once per conflicting head. One pass runs at a time; a change during a pass folds into one more pass after it.

## States per PR

- **clean**: not a draft and `mergeable_state` is anything but `dirty` or `unknown`.
- **conflicting**: not a draft and `dirty`.
- **unknown**: GitHub has not computed it yet. The next pass reads it again.
- Drafts and closed PRs drop out of the conflicting set.

Nothing is kept between passes except what the pane shows: an unknown PR keeps the mark it last had on screen. After each pass tf looks up the issues all open PRs close, drafts included, in one query (only when the conflicting, open or draft set changed). The pane marks the issues a conflicting PR closes ⚔️, those a draft waiting on Kevin's approval closes 🙋, and those any other open PR closes 📝 ([issue.md](issue.md)).

## Transitions

Each pass, for each **conflicting** PR at head H:

- A comment carries the marker for H: tf already started a resolver at this head, before or after a restart. Nothing happens.
- No such comment: tf comments the marker, then starts the conflict resolver (Haiku) with the PR, its head and base, and posts the notice "#N has conflicts: started the conflict resolver".
- A push to the PR gives a new head with no marker, so if it still conflicts, a new resolver starts.
- **unknown** PRs start nothing until a pass reads them as conflicting.
- A failed read or comment shows a warning "conflict resolver on #N: …", and the next pass tries again. A start that fails after the marker is written leaves that head without a resolver; the next push gets one. A rate limit ends the pass.

## The resolver

Merges the base into the PR branch in its own worktree and pushes. Never rebases or force-pushes. If it cannot resolve a conflict with confidence, it aborts and comments on the PR naming each file.

In Pi, tf makes the worktree `.worktrees/conflict-<N>` (detached at origin/main) and starts the resolver with it as its cwd; the resolver checks out the PR branch there. Nothing about it is kept in memory. Each refresh (`conflictResolvers` in `conflict-resolver.ts`) reads the `conflict-<N>` worktrees:

- A process has its cwd in the worktree: a resolver is at work on #N. The pane marks the issues #N closes as worked on, the chat context lists it, and auto mode counts it against `max_running`. One that changed nothing for `TF_HUNG_MS` is stopped, as with the issue agents ([agent-owner.md](agent-owner.md)).
- No process: the resolver stopped, so tf removes the worktree and its `conflict-<N>` branch.

A restart finds a resolver still at work from its process. Claude Code's resolvers work in the PR's own worktree, `.worktrees/<head branch>`, so an issue's PR is resolved in `.worktrees/issue-<N>` (#701). They make it when it is missing and leave it for the worktree sweep.

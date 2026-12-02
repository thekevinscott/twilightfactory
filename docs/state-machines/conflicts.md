# Conflicts

Finds open PRs that conflict with their base and starts the conflict resolver on each, once per pushed head. Nothing is stored: each poll reads GitHub and the resolver worktrees and acts on what they say now, so a restart changes nothing. Code: `conflictResolvers` in `packages/twilight-factory/src/conflict-resolver.ts` (agent prompt, the pass); `openMergeability` in `packages/gh/src/pull-requests.ts`; wiring in `pull-request-events.ts` (`pullRequestEvents`, which calls the pass every poll) and `extension.ts`.

## Inputs

| Input | Read from |
| --- | --- |
| open PRs | `GET /pulls?state=open`, every poll (`poll_ms`, default a minute), with ETags |
| mergeability | `GET /pulls/<n>` for each open non-draft PR, once per poll; `unknown` is read again on the next poll |
| started marker | the PR's comments: `<!-- tf:conflict <head sha> -->`, posted by tf when it starts a resolver at that head |
| resolver worktrees | `git worktree list`: `.worktrees/conflict-<N>` |
| resolver at work | a process whose cwd is inside `.worktrees/conflict-<N>` (`/proc/*/cwd`); one that changed nothing in the worktree for `TF_HUNG_MS` (20 minutes) is stopped |

## States per PR

- **clean**: not a draft and `mergeable_state` is anything but `dirty` or `unknown`.
- **conflicting**: not a draft and `dirty`.
- **unknown**: GitHub has not computed mergeability yet. tf does nothing for it this poll; the pane keeps what it showed last.
- **resolving**: `.worktrees/conflict-<N>` exists with a process in it (or tf is starting one there).
- Drafts and closed PRs are not read.

## Each poll

1. Each `.worktrees/conflict-<N>` with no process in it is removed (`git worktree remove --force`, then branch `conflict-<N>`): its resolver has stopped, and what it left half done goes with it.
2. Each **conflicting** PR that is not **resolving** and has no started marker for its current head: tf comments the marker on the PR, creates `.worktrees/conflict-<N>` detached at `origin/main`, starts the conflict resolver (Haiku) with that worktree as its cwd, and posts the notice "#N has conflicts: started the conflict resolver".
3. Same head with a marker: nothing, whether the resolver pushed, gave up or died. A push gives a new head, which has no marker.
4. The pane marks the issues closed by **conflicting** PRs 💥, those closed by **resolving** PRs 🟠, and those closed by any other open non-draft PR 🔀 ([pr-pane.md](pr-pane.md)). The 🔀 set is read again only when the set of open non-draft PR numbers changes.

## The resolver

Checks out the PR branch in its worktree, merges the base and pushes. Never rebases or force-pushes. If it cannot resolve a conflict with confidence, it aborts and comments on the PR naming each file. Then it stops, and the next poll removes its worktree.

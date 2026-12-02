# Conflicts

Finds open PRs that conflict with their base and starts the conflict resolver on each, once per pushed head. Code: `pullRequestConflicted` in `packages/gh/src/pull-requests.ts`; `packages/twilight-factory/src/conflict-resolver.ts` (agent prompt, `conflictedIssues`); wiring in `pull-request-events.ts` (`pullRequestEvents`) and `extension.ts` (`startResolver`).

## Inputs

| Input | Read from |
| --- | --- |
| open PRs | `GET /pulls?state=open`, every poll (`poll_ms`, default a minute), with ETags |
| mergeability | `GET /pulls/<n>` for each open non-draft PR; while `mergeable_state` is `unknown`, read again up to 5 times, 2 seconds apart |

## States per PR

- **clean**: not a draft and `mergeable_state` is anything but `dirty` or `unknown`.
- **conflicting**: not a draft and `dirty`.
- **unknown**: still `unknown` after the retries; keeps the state it last read as.
- Drafts and closed PRs drop out of the conflicting set.

The conflicting set and the set of open non-draft PRs are in memory. After each poll tf looks up the issues all open PRs close in one query (only when either set changed). The pane marks the issues a conflicting PR closes 💥, and those any other open PR closes 🔀 ([pr-pane.md](pr-pane.md)).

## Transitions

- A PR reads **conflicting** at a head not seen before: a `pull_request.conflicted` event, keyed `<number>:<head sha>`. tf starts the conflict resolver (Haiku) with the PR, its head and base, and posts the notice "#N has conflicts: started the conflict resolver".
- Same PR, same head, still conflicting: no event (the event source dedupes keys in memory).
- A push to the PR gives a new head; if it still conflicts, a new event.
- After a restart the dedupe is empty, so a conflicting PR fires again. The resolver's prompt covers that: if it already commented that it could not resolve this head, it stops.

## The resolver

Merges the base into the PR branch in its own worktree and pushes. Never rebases or force-pushes. If it cannot resolve a conflict with confidence, it aborts and comments on the PR naming each file. While it runs, the pane marks the issues its PR closes as worked on.

# Issue

Every issue is its own state machine, one instance per issue (#463). tf stores none of it: each render derives the state from what the last refresh read, so a restart changes nothing. The pane shows the state as the issue row's icon ([pr-pane.md](pr-pane.md)), and the issue view (Enter on a row) shows the same icon in its header (#497). Code: `issueState` in `packages/twilight-factory/src/issue-rows.ts`; its inputs come from `show`, `showWorking` and the fixer phases in `extension.ts`, and from the conflict pass (`conflicts.ts`, `conflictedIssues` in `conflict-resolver.ts`). The same machine is built on the generic machine as `issueMachine` in `packages/machine/src/issue.ts` (#667): it takes each input as an async iterable and emits a new state whenever one changes. tf does not use it yet.

## Inputs

| Input | Read from |
| --- | --- |
| open or closed, and the close reason | GitHub: the issue list (`gh.paneIssues`) and an epic's sub-issues |
| the PRs that close it, draft or not | GitHub: open PRs (`openMergeability`) and their `closingIssuesReferences` (`pullRequestDetails`) |
| a conflicting PR | GitHub: `mergeable_state` `dirty` on an open non-draft PR ([conflicts.md](conflicts.md)) |
| a draft waiting on Kevin | GitHub: an open draft PR whose body starts with `Needs Kevin's approval` (AGENTS.md, #444) |
| an agent at work | the OS: the red fixer on the red issues, a conflict resolver on its PR's issues, an issue agent on its issue |
| the fixer gave up | the red fixer's phase `question` ([red-fixer.md](red-fixer.md)) |
| its agents ran out of tries | the issue agent's phase `question`, after `MAX_RESUMES` ([issue-agent.md](issue-agent.md), #514) |

## States

First match wins:

| State | Icon | Condition |
| --- | --- | --- |
| MERGED | ✅ | closed as completed: by a merged PR, or done by hand |
| CLOSED | 🚫 | closed as not planned |
| NEEDS_KEVIN | 🙋 | the fixer or the issue's agents asked Kevin (phase `question`), or a draft PR that closes it waits on his approval |
| WORKING | 🟡 | an agent process works on it |
| CONFLICTED | ⚔️ | an open PR that closes it conflicts with main |
| PR | 📝 | an open PR closes it, draft or ready |
| UNCLAIMED | `○` (dim) | open, no agent, no PR |

WORKING sits above CONFLICTED: the agent on a conflicted issue is the resolver, there to fix that conflict, so the row says it is being worked on. Once an agent stops, the issue falls to whatever is left: CONFLICTED, PR while its PR waits to merge, or UNCLAIMED if it opened none. It never falls back to looking untouched while a PR closes it.

## Transitions

None are stored. Each refresh reads the inputs again and the state follows: an agent starting moves an issue to WORKING, its PR opening and the agent exiting to PR, a conflict to CONFLICTED, Kevin marking a draft ready to PR, the PR merging to MERGED.

## Kevin's answer in the issue view

When open drafts wait on Kevin's approval for the issue (#519), the issue view says so in one line under the byline: `Needs you: approve or reject PR #<n>`, with the reason from the body's first line. A draft counts when its body starts with `Needs Kevin's approval` and mentions `#<issue>` (`Fixes` or `Refs`), or its branch is `issue-<issue>` or `issue-<issue>-…`. The smallest draft comes first, since the one to approve is kept small; the others are listed under it. Above the issue body the view shows that PR's title, its summary from the body and its files with lines added and removed. Code: `approvalPullRequests` in `packages/gh/src/approvals.ts`, `approvalPanel` in `packages/twilight-factory/src/approval-view.ts`.

- `d` shows the PR's diff in the review view; Esc goes back to the issue.
- `y`, then `y` again, marks the PR ready: that is Kevin's approval, and auto-merge takes over on the next refresh.
- `n`, then `n` again, comments `Kevin does not approve this change.` on the PR and closes it.
- Any other key after `y` or `n` cancels.

These are Kevin's answers on GitHub; the state follows them on the next refresh like any other input.

Epics have a machine of their own ([epic-close.md](epic-close.md)).

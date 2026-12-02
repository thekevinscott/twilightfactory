# Epic close

tf closes an epic once its work is done. Code: `closeDoneEpics` and `doneEpics` in `packages/gh/src/issues.ts`, called by the pane machine in `packages/twilight-factory/src/core.ts` after each refresh's `gh.paneIssues` read.

## Inputs

The open issues from `gh.paneIssues`, each with its sub-issue progress (`sub_issues_summary`) and its sub-issues with their states. Nothing is stored: each refresh derives it again from GitHub.

## Rule

On every refresh, for each open issue:

1. No sub-issues: leave it open. An epic with no sub-issues yet is not done.
2. Fewer sub-issues read than its total (more than one page): leave it open.
3. Any sub-issue open: leave it open.
4. Every sub-issue closed, merged or not planned alike: close it as completed (`state: closed`, `state_reason: completed`).

The epic label is not required: any issue with sub-issues is an epic, as in the pane ([pr-pane.md](pr-pane.md)).

A closed epic drops out of the next refresh's list, so the pane fades it out like any closed issue. A failed close shows a warning and is tried again on the next refresh; a rate limit is silent.

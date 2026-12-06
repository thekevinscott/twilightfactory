import type { Issue, IssueComment, LabeledIssue } from "./issue-watchers.js";
import type { MainValues } from "./main-watcher.js";
import type { CheckedPullRequest, ClosedPullRequest, ConflictedPullRequest, PullRequest, ReviewedPullRequest } from "./pull-requests.js";
import type { Run } from "./runs.js";
import type { SubIssueChange } from "./sub-issues.js";

// What each event type carries. A family (`pull_request`) gets every event of its types.
export interface GHEvents {
  pull_request: PullRequest | ClosedPullRequest | ConflictedPullRequest | ReviewedPullRequest | CheckedPullRequest;
  "pull_request.opened": PullRequest;
  "pull_request.edited": PullRequest;
  "pull_request.closed": ClosedPullRequest;
  "pull_request.conflicted": ConflictedPullRequest;
  "pull_request.reviewed": ReviewedPullRequest;
  "pull_request.checked": CheckedPullRequest;
  main: MainValues[keyof MainValues];
  "main.run": MainValues["main.run"];
  "main.measured_run": MainValues["main.measured_run"];
  "main.red_run": MainValues["main.red_run"];
  "main.green_run": MainValues["main.green_run"];
  "main.head": MainValues["main.head"];
  "main.red_issues": MainValues["main.red_issues"];
  issues: Issue | LabeledIssue;
  "issues.opened": Issue;
  "issues.edited": Issue;
  "issues.closed": Issue;
  "issues.reopened": Issue;
  "issues.labeled": LabeledIssue;
  "issues.unlabeled": LabeledIssue;
  issue_comment: IssueComment;
  "issue_comment.created": IssueComment;
  sub_issues: SubIssueChange;
  "sub_issues.sub_issue_added": SubIssueChange;
  "sub_issues.sub_issue_removed": SubIssueChange;
  "sub_issues.sub_issue_closed": SubIssueChange;
  "sub_issues.sub_issue_reopened": SubIssueChange;
  workflow_run: Run;
  "workflow_run.requested": Run;
  "workflow_run.in_progress": Run;
  "workflow_run.completed": Run;
}

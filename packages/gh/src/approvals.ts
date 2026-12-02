// Draft pull requests that wait on Kevin's approval (AGENTS.md), and his answer to them (#519).
import type { Octokit } from "@octokit/rest";

// A draft opened for Kevin's approval starts its body with this.
export const NEEDS_APPROVAL = "Needs Kevin's approval";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export interface ApprovalFile {
  name: string;
  additions: number;
  deletions: number;
  // GitHub leaves it out for binary and very large files.
  patch?: string;
}

export interface ApprovalPullRequest {
  number: number;
  nodeId: string;
  title: string;
  body: string;
  url: string;
  files: ApprovalFile[];
}

export const changedLines = ({ files }: Pick<ApprovalPullRequest, "files">) =>
  files.reduce((sum, { additions, deletions }) => sum + additions + deletions, 0);

// An approval draft may only refer to its issue (`Refs #N`), so its branch or any mention of the issue counts.
const isFor = (issue: number, body: string, branch: string) =>
  new RegExp(`#${issue}(?!\\d)`).test(body) || branch === `issue-${issue}` || branch.startsWith(`issue-${issue}-`);

// The open drafts waiting on Kevin's approval for the issue, smallest first: the one to approve is kept small (AGENTS.md).
export const approvalPullRequests = async (github: Octokit, repo: string, issue: number): Promise<ApprovalPullRequest[]> => {
  const { data } = await github.rest.pulls.list({ ...split(repo), state: "open", per_page: 100 });
  const waiting = data.filter(pr => pr.draft && (pr.body ?? "").trimStart().startsWith(NEEDS_APPROVAL) && isFor(issue, pr.body ?? "", pr.head.ref));
  const found = await Promise.all(
    waiting.map(async pr => {
      const { data: files } = await github.rest.pulls.listFiles({ ...split(repo), pull_number: pr.number, per_page: 100 });
      return {
        number: pr.number,
        nodeId: pr.node_id,
        title: pr.title,
        body: pr.body ?? "",
        url: pr.html_url,
        files: files.map(file => ({ name: file.filename, additions: file.additions, deletions: file.deletions, patch: file.patch })),
      };
    }),
  );
  return found.toSorted((a, b) => changedLines(a) - changedLines(b) || a.number - b.number);
};

const markReadyMutation = `
mutation MarkPullRequestReady($pullRequestId: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) {
    pullRequest { number }
  }
}`;

// Kevin approves by marking the draft ready; tf then turns auto-merge on, as for any pull request.
export const approvePullRequest = async (github: Octokit, nodeId: string): Promise<void> => {
  await github.graphql(markReadyMutation, { pullRequestId: nodeId });
};

export const REJECTED = "Kevin does not approve this change.";

export const rejectPullRequest = async (github: Octokit, repo: string, number: number): Promise<void> => {
  await github.rest.issues.createComment({ ...split(repo), issue_number: number, body: REJECTED });
  await github.rest.pulls.update({ ...split(repo), pull_number: number, state: "closed" });
};

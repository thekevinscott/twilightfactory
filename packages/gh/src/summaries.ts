import type { Octokit } from "@octokit/rest";
import { type Run, runKind } from "./index.js";

export interface PullRequestSummary {
  number: number;
  title: string;
  url: string;
  draft: boolean;
  author: string;
  head: string;
  state: "open" | "merged" | "closed";
}

export interface IssueSummary {
  number: number;
  title: string;
  url: string;
  labels: string[];
}

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

const CLOSED_SHOWN = 5;

const prState = (pr: { closed_at: string | null; merged_at: string | null }): PullRequestSummary["state"] => {
  if (pr.closed_at === null) { return "open"; }
  return pr.merged_at === null ? "closed" : "merged";
};

export const pullRequestSummaries = async (github: Octokit, repo: string): Promise<PullRequestSummary[]> => {
  const [open, closed] = await Promise.all([
    github.rest.pulls.list({ ...split(repo), state: "open", per_page: 100 }),
    github.rest.pulls.list({ ...split(repo), state: "closed", sort: "updated", direction: "desc", per_page: CLOSED_SHOWN }),
  ]);
  return [...open.data.filter(pr => pr.closed_at === null), ...closed.data.filter(pr => pr.closed_at !== null)].map(pr => ({
    number: pr.number,
    title: pr.title,
    url: pr.html_url,
    draft: pr.draft ?? false,
    author: pr.user?.login ?? "",
    head: pr.head.ref,
    state: prState(pr),
  }));
};

export const openIssues = async (github: Octokit, repo: string): Promise<IssueSummary[]> => {
  const { data } = await github.rest.issues.listForRepo({ ...split(repo), state: "open", per_page: 100 });
  return data
    .filter(issue => !issue.pull_request)
    .map(issue => ({
      number: issue.number,
      title: issue.title,
      url: issue.html_url,
      labels: issue.labels.map(label => (typeof label === "string" ? label : (label.name ?? ""))).filter(Boolean),
    }));
};

export interface QueuedIssue {
  number: number;
  labels: string[];
  body: string;
  // An epic's open sub-issues, in GitHub's order.
  subIssues?: number[];
}

export const issueQueue = async (github: Octokit, repo: string): Promise<QueuedIssue[]> => {
  const { data } = await github.rest.issues.listForRepo({ ...split(repo), state: "open", per_page: 100 });
  return Promise.all(
    data
      .filter(issue => !issue.pull_request)
      .map(async issue => {
        const queued = {
          number: issue.number,
          labels: issue.labels.map(label => (typeof label === "string" ? label : (label.name ?? ""))).filter(Boolean),
          body: issue.body ?? "",
        };
        if (!issue.sub_issues_summary?.total) { return queued; }
        const subs = await github.rest.issues.listSubIssues({ ...split(repo), issue_number: issue.number, per_page: 100 });
        return Object.assign(queued, { subIssues: subs.data.filter(sub => sub.state === "open").map(sub => sub.number) });
      }),
  );
};

export interface NewIssue {
  title: string;
  body: string;
  labels?: string[];
}

export const createIssue = async (github: Octokit, repo: string, issue: NewIssue): Promise<{ number: number; url: string }> => {
  const { data } = await github.rest.issues.create({ ...split(repo), ...issue });
  return { number: data.number, url: data.html_url };
};

export const pullRequestLine =(pr: PullRequestSummary): string =>
  [`#${pr.number}`, pr.state, ...(pr.draft ? ["draft"] : []), JSON.stringify(pr.title), `by ${pr.author}`, `from ${pr.head}`, pr.url].join(" ");

export const issueLine = (issue: IssueSummary): string =>
  [`#${issue.number}`, JSON.stringify(issue.title), ...(issue.labels.length > 0 ? [`[${issue.labels.join(", ")}]`] : []), issue.url].join(" ");

export const runLine = (run: Run): string =>
  [
    runKind(run),
    run.status,
    ...(run.conclusion ? [run.conclusion] : []),
    run.headSha.slice(0, 7),
    run.createdAt,
    run.url,
  ].join(" ");

export interface IssueComment {
  author: string;
  createdAt: string;
  body: string;
}

export interface IssueDetail {
  number: number;
  title: string;
  url: string;
  state: "open" | "closed";
  author: string;
  labels: string[];
  body: string;
  comments: IssueComment[];
}

export const issueDetail = async (github: Octokit, repo: string, number: number): Promise<IssueDetail> => {
  const [{ data: issue }, { data: comments }] = await Promise.all([
    github.rest.issues.get({ ...split(repo), issue_number: number }),
    github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 }),
  ]);
  return {
    number: issue.number,
    title: issue.title,
    url: issue.html_url,
    state: issue.state === "closed" ? "closed" : "open",
    author: issue.user?.login ?? "",
    labels: issue.labels.map(label => (typeof label === "string" ? label : (label.name ?? ""))).filter(Boolean),
    body: issue.body ?? "",
    comments: comments.map(comment => ({
      author: comment.user?.login ?? "",
      createdAt: comment.created_at,
      body: comment.body ?? "",
    })),
  };
};

import * as gh from "twilight-gh";
import { type Static, type TSchema, Type } from "typebox";
import { githubRepo } from "./github-repo.js";
import { githubToken } from "./token.js";

// tf's agents reach GitHub only through these, so their calls go through twilight-gh's throttled pool, not the gh CLI.
// No host here: Pi loads them with agent-tools.ts, and `tf mcp` serves them to Claude Code (mcp.ts).

export const TOOLS = {
  runs: "tf_runs",
  runLogs: "tf_run_logs",
  prView: "tf_pr_view",
  prDiff: "tf_pr_diff",
  issueView: "tf_issue_view",
  issueCreate: "tf_issue_create",
  comment: "tf_comment",
  prCreate: "tf_pr_create",
  autoMerge: "tf_pr_auto_merge",
  prTests: "tf_pr_tests",
} as const;

const GH_CLI = /(?:^|[\s;&|(`$])gh(?:\s|$)/;
const GITHUB_API = /api\.github\.com/;

export const refusal = `tf blocks the gh CLI and direct GitHub API calls here, so every call shares tf's rate limit. Use tf's tools instead: ${Object.values(TOOLS).join(", ")}. git push and git fetch are fine.`;

const noSignIn = () => {
  throw new Error("tf's agents can't sign in to GitHub; set GH_TOKEN or run gh auth login");
};

const target = async (cwd: string) => ({ github: gh.client(await githubToken(noSignIn)), repo: await githubRepo(cwd) });

// One of the tf_* tools.
export interface AgentTool {
  name: string;
  description: string;
  promptSnippet: string;
  parameters: TSchema;
  run: (params: never, cwd: string) => Promise<string>;
}

const tool = <T extends TSchema>(definition: {
  name: string;
  description: string;
  promptSnippet: string;
  parameters: T;
  run: (params: Static<T>, cwd: string) => Promise<string>;
}): AgentTool => definition as unknown as AgentTool;

const number = (description: string) => Type.Object({ number: Type.Number({ description }) });

export const agentToolList: AgentTool[] = [
  tool({
    name: TOOLS.runs,
    description: `The newest ${gh.WORKFLOW} runs on main, one line each: id, kind, status, conclusion, head commit, time and URL, like \`gh run list --workflow ${gh.WORKFLOW} --branch main\`.`,
    promptSnippet: `List recent ${gh.WORKFLOW} runs on main`,
    parameters: Type.Object({ count: Type.Optional(Type.Number({ description: "How many runs, newest first; at most 100, default 30" })) }),
    run: async (params, cwd) => {
      const { github, repo } = await target(cwd);
      const runs = await gh.recentRuns(github, repo, Math.min(100, Math.max(1, Math.floor(params.count ?? 30))));
      return runs.map(run => `${run.id} ${gh.runLine(run)}`).join("\n") || "No runs.";
    },
  }),
  tool({
    name: TOOLS.runLogs,
    description: "The logs of a workflow run's failed jobs, from each failed step on, like `gh run view <id> --log-failed`.",
    promptSnippet: "Read a failed workflow run's logs",
    parameters: Type.Object({ run_id: Type.Number({ description: "The run's id" }) }),
    run: async (params, cwd) => {
      const { github, repo } = await target(cwd);
      return await gh.failedRunLogs(github, repo, params.run_id);
    },
  }),
  tool({
    name: TOOLS.prView,
    description: "A pull request's title, state, branches, description and comments, like `gh pr view <number> --comments`.",
    promptSnippet: "View a pull request with its comments",
    parameters: number("The pull request's number"),
    run: async (params, cwd) => {
      const { github, repo } = await target(cwd);
      return await gh.pullRequestView(github, repo, params.number);
    },
  }),
  tool({
    name: TOOLS.prDiff,
    description: "A pull request's diff, like `gh pr diff <number>`.",
    promptSnippet: "Read a pull request's diff",
    parameters: number("The pull request's number"),
    run: async (params, cwd) => {
      const { github, repo } = await target(cwd);
      return await gh.pullRequestDiff(github, repo, params.number);
    },
  }),
  tool({
    name: TOOLS.issueView,
    description: "An issue with its labels, body and comments, like `gh issue view <number> --comments`.",
    promptSnippet: "View an issue with its comments",
    parameters: number("The issue's number"),
    run: async (params, cwd) => {
      const { github, repo } = await target(cwd);
      const issue = await gh.issueDetail(github, repo, params.number);
      return [
        `#${issue.number} ${issue.title}`,
        `state: ${issue.state} · author: ${issue.author} · labels: ${issue.labels.join(", ") || "none"}`,
        `url: ${issue.url}`,
        "",
        issue.body,
        ...issue.comments.map(comment => `\n--- ${comment.author} at ${comment.createdAt}\n${comment.body}`),
      ].join("\n");
    },
  }),
  tool({
    name: TOOLS.issueCreate,
    description: "File an issue in this repository. Returns its number and URL.",
    promptSnippet: "File an issue",
    parameters: Type.Object({
      title: Type.String(),
      body: Type.String(),
      labels: Type.Optional(Type.Array(Type.String(), { description: "Labels to add, e.g. red" })),
    }),
    run: async (params, cwd) => {
      const { github, repo } = await target(cwd);
      const issue = await gh.createIssue(github, repo, params);
      return `Filed #${issue.number} ${issue.url}`;
    },
  }),
  tool({
    name: TOOLS.comment,
    description: "Comment on an issue or a pull request.",
    promptSnippet: "Comment on an issue or pull request",
    parameters: Type.Object({ number: Type.Number({ description: "The issue's or pull request's number" }), body: Type.String() }),
    run: async (params, cwd) => {
      const { github, repo } = await target(cwd);
      await gh.commentOnIssue(github, repo, params.number, params.body);
      return `Commented on #${params.number}`;
    },
  }),
  tool({
    name: TOOLS.prCreate,
    description: "Open a pull request from a pushed branch. Returns its URL.",
    promptSnippet: "Open a pull request",
    parameters: Type.Object({
      head: Type.String({ description: "The pushed branch" }),
      base: Type.Optional(Type.String({ description: "Defaults to main" })),
      title: Type.String(),
      body: Type.String(),
      draft: Type.Optional(Type.Boolean()),
    }),
    run: async (params, cwd) => {
      const { github, repo } = await target(cwd);
      return `Opened ${await gh.createPullRequest(github, repo, { ...params, base: params.base ?? "main" })}`;
    },
  }),
  tool({
    name: TOOLS.autoMerge,
    description: "Turn on auto-merge (merge commit) for a pull request, like `gh pr merge <number> --auto --merge`.",
    promptSnippet: "Turn on auto-merge for a pull request",
    parameters: number("The pull request's number"),
    run: async (params, cwd) => {
      const { github, repo } = await target(cwd);
      return `Auto-merge on #${params.number}: ${await gh.autoMerge(github, repo, params.number)}`;
    },
  }),
  tool({
    name: TOOLS.prTests,
    description: `Dispatch ${gh.PR_WORKFLOW} on a pushed branch, like \`gh workflow run ${gh.PR_WORKFLOW} --ref <branch>\`. Never main.`,
    promptSnippet: `Check a branch with ${gh.PR_WORKFLOW}`,
    parameters: Type.Object({ branch: Type.String() }),
    run: async (params, cwd) => {
      const { github, repo } = await target(cwd);
      await gh.dispatchPullRequestTests(github, repo, params.branch);
      return `Dispatched ${gh.PR_WORKFLOW} on ${params.branch}`;
    },
  }),
];

// A Bash command that would reach GitHub around tf's tools: the reason to refuse it, or nothing.
export const blockedCommand = (command: string) => (GH_CLI.test(command) || GITHUB_API.test(command) ? refusal : undefined);

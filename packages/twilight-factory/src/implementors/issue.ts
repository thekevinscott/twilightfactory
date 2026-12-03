import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as gh from "twilight-gh";
import type { IssueState } from "twilight-issue-machine";
import type { Implementor } from "twilight-state-machine";
import { agentWorktree, dropWorktree, issueBranch } from "../agent-worktree.js";
import { type Action, type GitHub, git, nothing, push, pushed } from "./action.js";
import type { AgentTarget } from "./agent.js";

export const ISSUE_STATE_FILE = ".state/agent/agent.json";
export const ISSUE_SUMMARY_FILE = ".state/agent/summary.md";
export const SUMMARY_MAX = 300;

const readSummary = (dir: string) => readFile(path.join(dir, ISSUE_SUMMARY_FILE), "utf8").then(text => text.trim(), () => "");

// review-groups.ts shows the body's first paragraph, so the summary must be one short paragraph.
const summaryReady = (summary: string) => summary !== "" && summary.length <= SUMMARY_MAX && !/\n\s*\n/.test(summary);

export interface IssueContext {
  github: GitHub;
  repo: string;
  cwd: string;
  issue: number;
  // One step of the agent machine with the issue's parameters (issueAgent).
  agent: Action;
  // Asks the Claude Code mod to stop the issue's subagent (AgentRequests.stop).
  stopAgent: () => void;
}

export const issueImplementor = ({ github, repo, cwd, issue, agent, stopAgent }: IssueContext): Implementor<IssueState, Action> => {
  const branch = issueBranch(issue);
  return {
    WAIT: nothing,
    STOP_AGENT: async () => {
      const dir = await agentWorktree(cwd, branch);
      stopAgent();
      const file = path.join(dir, ISSUE_STATE_FILE);
      const state = JSON.parse(await readFile(file, "utf8")) as object;
      await writeFile(file, `${JSON.stringify({ ...state, state: "stopped" })}\n`);
    },
    CLEANUP: async () => dropWorktree(cwd, await agentWorktree(cwd, branch), branch),
    CLOSE: () => gh.closeIssue(github, repo, issue),
    AGENT: agent,
  };
};

export interface IssueAgentContext {
  github: GitHub;
  repo: string;
  cwd: string;
  issue: { number: number; title: string; labels: readonly string[] };
  launch: AgentTarget["launch"];
}

const openPullRequest = async ({ github, repo, issue }: IssueAgentContext, branch: string) =>
  (await gh.issuePullRequests(github, repo, issue.number)).some(pr => !pr.merged && pr.branch === branch);

// CREATE_PR, or PUSH once the PR exists. The PR's body names the issue, so the issue closes when it merges.
const deliver = (context: IssueAgentContext, branch: string) => async (dir: string) => {
  const { github, repo, issue } = context;
  const open = await openPullRequest(context, branch);
  await push(dir, branch);
  if (open) { return; }
  const subjects = await git(dir, "log", "--format=%s", "origin/main..HEAD");
  // Approval drafts are found by the body's start (approvals.ts), so that line goes before the summary.
  const messages = await git(dir, "log", "--format=%B", "origin/main..HEAD");
  const approval = [...new Set(messages.split("\n").filter(line => line.startsWith(gh.NEEDS_APPROVAL)))].join("\n");
  const body = [approval, await readSummary(dir), subjects, `Fixes #${issue.number}`].filter(Boolean).join("\n\n");
  const url = await gh.createPullRequest(github, repo, { head: branch, base: "main", title: issue.title, body });
  const number = Number(url.split("/").at(-1));
  await gh.autoMerge(github, repo, number);
  if (issue.labels.includes(gh.RED_LABEL)) { await gh.addLabel(github, repo, number, gh.RUN_CI_LABEL); }
};

export const issueAgent = (context: IssueAgentContext): AgentTarget => {
  const branch = issueBranch(context.issue.number);
  return {
    github: context.github,
    repo: context.repo,
    cwd: context.cwd,
    number: context.issue.number,
    branch,
    from: "main",
    stateFile: ISSUE_STATE_FILE,
    launch: context.launch,
    deliver: deliver(context, branch),
    delivered: async dir => (await pushed(dir, branch)) && (await openPullRequest(context, branch)),
    ready: async dir => summaryReady(await readSummary(dir)),
    keepStateFile: true,
  };
};

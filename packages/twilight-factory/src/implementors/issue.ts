import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as gh from "twilight-gh";
import type { IssueState } from "twilight-issue-machine";
import type { Implementor } from "twilight-state-machine";
import { ASKED } from "../agent-owner.js";
import { agentWorktree, dropWorktree, issueBranch } from "../agent-worktree.js";
import { type Action, type GitHub, git, nothing, push, pushed } from "./action.js";
import type { AgentTarget } from "./agent.js";
import { pullRequestBody } from "./pull-request-body.js";

export const ISSUE_STATE_FILE = ".state/agent/agent.json";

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

const branchPullRequests = async ({ github, repo, issue }: IssueAgentContext, branch: string) =>
  (await gh.issuePullRequests(github, repo, issue.number, { closed: true })).filter(pr => pr.branch === branch);

const isOpen = (pr: gh.IssuePullRequest) => !(pr.merged || pr.closed);

const holds = (dir: string, sha: string) => git(dir, "merge-base", "--is-ancestor", sha, "HEAD").then(() => true, () => false);

// Kevin closing the branch's PR unmerged rejects its commits: tf never pushes them into another PR (#1103). A branch
// reset since then holds none of them, so a PR closed before that is history.
const rejected = async (dir: string, pulls: gh.IssuePullRequest[]) => {
  for (const pr of pulls) {
    if (pr.closed && !pr.merged && (await holds(dir, pr.headSha))) { return true; }
  }
  return false;
};

// With the issue still open, the rejection asks for a fresh attempt from main (#1115). The remote branch goes too, so
// the new agent's push merges none of it back; GitHub can still restore it from the closed PR.
const restart = async (dir: string, branch: string) => {
  await git(dir, "reset", "-q", "--hard", "origin/main");
  await git(dir, "push", "-q", "origin", "--delete", branch).catch(() => undefined);
  await git(dir, "update-ref", "-d", `refs/remotes/origin/${branch}`).catch(() => undefined);
  const file = path.join(dir, ISSUE_STATE_FILE);
  if (!existsSync(file)) { return; }
  const state = JSON.parse(await readFile(file, "utf8")) as object;
  await writeFile(file, `${JSON.stringify({ ...state, state: "not-started" })}\n`);
};

// A draft waiting on Kevin whose rework dropped what needed him goes ready with auto-merge, like any other PR. Runs
// before the body update, which would drop the approval line it checks for.
const readyWhenApprovalDropped = async ({ github, repo }: IssueAgentContext, pr: gh.IssuePullRequest, approval: string | undefined) => {
  if (!pr.draft || approval) { return; }
  const [owner = "", name = ""] = repo.split("/");
  const { data } = await github.rest.pulls.get({ owner, repo: name, pull_number: pr.number });
  if (!(data.draft && (data.body ?? "").trimStart().startsWith(gh.NEEDS_APPROVAL))) { return; }
  await gh.approvePullRequest(github, data.node_id);
  await gh.enableAutoMerge(github, { nodeId: data.node_id, draft: false });
};

// CREATE_PR, or PUSH once the PR exists. The PR's body names the issue, so the issue closes when it merges, and follows
// the branch on every push (#1188).
const deliver = (context: IssueAgentContext, branch: string) => async (dir: string) => {
  const { github, repo, issue } = context;
  const pulls = await branchPullRequests(context, branch);
  if (await rejected(dir, pulls)) {
    await restart(dir, branch);
    return;
  }
  const open = pulls.find(isOpen);
  const { body, approval } = await pullRequestBody(dir, issue.number);
  await push(dir, branch);
  if (open) {
    await readyWhenApprovalDropped(context, open, approval);
    await gh.updatePullRequestBody(github, repo, open.number, body);
    return;
  }
  const url = await gh.createPullRequest(github, repo, { head: branch, base: "main", title: issue.title, body, draft: Boolean(approval) });
  const number = Number(url.split("/").at(-1));
  if (!approval) { await gh.autoMerge(github, repo, number); }
  if (issue.labels.includes(gh.RED_LABEL)) { await gh.addLabel(github, repo, number, gh.RUN_CI_LABEL); }
};

// A fixer that ends with no fix leaves main failing, which is never done: tf hands the red issue to Kevin (#987).
const NO_FIX = `The fixer finished with no fix, so main is still failing. Kevin, this needs you.\n\n${ASKED}`;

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
    delivered: async dir => {
      const pulls = await branchPullRequests(context, branch);
      return !(await rejected(dir, pulls)) && (await pushed(dir, branch)) && pulls.some(isOpen);
    },
    keepStateFile: true,
    ...(context.issue.labels.includes(gh.RED_LABEL) ? { commentFooter: NO_FIX } : {}),
  };
};

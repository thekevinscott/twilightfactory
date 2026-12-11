import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import type { IssueState } from 'twilight-issue-machine';
import type { Implementor } from 'twilight-state-machine';
import { agentWorktree, dropWorktree, issueBranch } from '../agent-worktree.js';
import { type Action, type GitHub, git, nothing, push, pushed } from './action.js';
import type { AgentTarget } from './agent.js';
import { pullRequestBody } from './pull-request-body.js';

export const ISSUE_STATE_FILE = '.state/agent/agent.json';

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
      const state = JSON.parse(await readFile(file, 'utf8')) as object;
      await writeFile(file, `${JSON.stringify({ ...state, state: 'stopped' })}\n`);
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
  issue: { number: number; title: string; labels: readonly string[]; body?: string };
  launch: AgentTarget['launch'];
  held?: AgentTarget['held'];
  // The issue's state from gh's latest event, read when delivering.
  closed?: () => boolean;
  // `merge` in .twilightfactory.toml; with "train", a train lands the PR, not auto-merge (#1802).
  merge?: 'main' | 'train';
}

const branchPullRequests = ({ github, repo }: IssueAgentContext, branch: string) => gh.branchPullRequests(github, repo, branch);

const isOpen = (pr: gh.IssuePullRequest) => !(pr.merged || pr.closed);

const holds = (dir: string, sha: string) =>
  git(dir, 'merge-base', '--is-ancestor', sha, 'HEAD').then(
    () => true,
    () => false,
  );

// Kevin closing the branch's PR unmerged rejects its commits: tf never pushes them into another PR (#1103). A branch
// reset since then holds none of them, so a PR closed before that is history.
const rejectedHeads = async (dir: string, pulls: gh.IssuePullRequest[]) => {
  const heads: string[] = [];
  for (const pr of pulls) {
    if (pr.closed && !pr.merged && (await holds(dir, pr.headSha))) {
      heads.push(pr.headSha);
    }
  }
  return heads;
};

const rejected = async (dir: string, pulls: gh.IssuePullRequest[]) => (await rejectedHeads(dir, pulls)).length > 0;

const latest = async (dir: string, heads: string[]) => {
  let last = heads[0] as string;
  for (const head of heads.slice(1)) {
    if (
      await git(dir, 'merge-base', '--is-ancestor', last, head).then(
        () => true,
        () => false,
      )
    ) {
      last = head;
    }
  }
  return last;
};

// The agent's commits after the rejected ones were never delivered, so they move onto main instead of going with them
// (#1518). One that conflicts there stays under refs/tf/undelivered/<branch>.
const dropRejected = async (dir: string, branch: string, head: string) => {
  if ((await git(dir, 'rev-parse', 'HEAD')) === (await git(dir, 'rev-parse', head))) {
    await git(dir, 'reset', '-q', '--hard', 'origin/main');
    return;
  }
  const moved = await git(dir, 'rebase', '-q', '--onto', 'origin/main', head).then(
    () => true,
    () => false,
  );
  if (moved) {
    return;
  }
  await git(dir, 'rebase', '--abort').catch(() => undefined);
  await git(dir, 'update-ref', `refs/tf/undelivered/${branch}`, 'HEAD');
  await git(dir, 'reset', '-q', '--hard', 'origin/main');
};

// With the issue still open, the rejection asks for a fresh attempt from main (#1115). The remote branch goes too, so
// the new agent's push merges none of it back; GitHub can still restore it from the closed PR.
const restart = async (dir: string, branch: string, head: string) => {
  await dropRejected(dir, branch, head);
  await git(dir, 'push', '-q', 'origin', '--delete', branch).catch(() => undefined);
  await git(dir, 'update-ref', '-d', `refs/remotes/origin/${branch}`).catch(() => undefined);
  const file = path.join(dir, ISSUE_STATE_FILE);
  if (!existsSync(file)) {
    return;
  }
  const state = JSON.parse(await readFile(file, 'utf8')) as object;
  await writeFile(file, `${JSON.stringify({ ...state, state: 'not-started' })}\n`);
};

// CREATE_PR, or PUSH once the PR exists. The PR's body names the issue, so the issue closes when it merges, and follows
// the branch on every push (#1188).
// A close can land after the tick read the issue open; its agent's commits are never delivered (#1497).
const deliver = (context: IssueAgentContext, branch: string) => async (dir: string) => {
  const { github, repo, issue, closed } = context;
  if (closed?.()) {
    return;
  }
  const pulls = await branchPullRequests(context, branch);
  const heads = await rejectedHeads(dir, pulls);
  if (heads.length > 0) {
    await restart(dir, branch, await latest(dir, heads));
    return;
  }
  const open = pulls.find(isOpen);
  const body = await pullRequestBody(dir, issue.number);
  await push(dir, branch);
  if (open) {
    await gh.updatePullRequestBody(github, repo, open.number, body);
    return;
  }
  const url = await gh.createPullRequest(github, repo, { head: branch, base: 'main', title: issue.title, body });
  const number = Number(url.split('/').at(-1));
  if (context.merge !== 'train') {
    await gh.autoMerge(github, repo, number);
  }
};

// A fixer's issue names the commit main's run failed on, which its agent works from (#2464).
const failedCommit = ({ labels, body }: IssueAgentContext['issue']) =>
  labels.includes(gh.RED_LABEL) ? / on main failed at (?<sha>[0-9a-f]+)/.exec(body ?? '')?.groups?.sha : undefined;

export const issueAgent = (context: IssueAgentContext): AgentTarget => {
  const branch = issueBranch(context.issue.number);
  const start = failedCommit(context.issue);
  return {
    github: context.github,
    repo: context.repo,
    cwd: context.cwd,
    number: context.issue.number,
    branch,
    from: 'main',
    ...(start ? { start } : {}),
    stateFile: ISSUE_STATE_FILE,
    launch: context.launch,
    held: context.held,
    deliver: deliver(context, branch),
    // Asked on every tick of an issue waiting on its pull request, so the open list answers first. A rejected pull
    // request is closed, so only a branch with none open reads its own list (#2956).
    delivered: async dir => {
      if (!(await pushed(dir, branch))) {
        return false;
      }
      if ((await gh.openBranchPullRequests(context.github, context.repo, branch)).length > 0) {
        return true;
      }
      const pulls = await branchPullRequests(context, branch);
      return !(await rejected(dir, pulls)) && pulls.some(isOpen);
    },
    keepStateFile: true,
    restarts: true,
  };
};

import * as gh from 'twilight-gh';
import type { PullRequestState } from 'twilight-pull-request-machine';
import type { Implementor } from 'twilight-state-machine';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { agentWorktree } from '../agent-worktree.js';
import { type Action, type GitHub, git, nothing, push, pushed } from './action.js';
import { type AgentTarget, agentWorking } from './agent.js';
import { pullRequestBody } from './pull-request-body.js';

export const PULL_REQUEST_STATE_FILE = '.state/pr/agent.json';

// From its start until it has delivered or commented, so the issue's machine never pushes its commits for it and
// leaves it nothing to deliver (#1768). A branch not yet fetched counts as no agent.
export const pullRequestAgentWorking = (cwd: string, branch: string) =>
  agentWorking({ cwd, branch, from: branch, stateFile: PULL_REQUEST_STATE_FILE, delivered: dir => pushed(dir, branch) }).catch(() => false);

export interface PullRequestRef {
  number: number;
  nodeId: string;
  draft: boolean;
  head: string;
}

export interface PullRequestContext {
  github: GitHub;
  repo: string;
  pr: PullRequestRef;
  // One step of the agent machine with the PR's parameters (pullRequestAgent).
  agent: Action;
  // Asks the Claude Code mod to stop the PR's subagent (AgentRequests.stop).
  stopAgent?: (name: string) => void;
  cwd?: string;
}

// The commits it made that its merged or closed PR lacks are kept, as DELIVER keeps them after a merge (#1806).
const stopPullRequestAgent = async (cwd: string, pr: PullRequestRef, stop: (name: string) => void) => {
  const dir = await agentWorktree(cwd, pr.head);
  stop(`pr #${pr.number}`);
  const ahead = await git(dir, 'rev-list', '--count', `origin/${pr.head}..HEAD`).then(Number, () => 1);
  if (ahead > 0) {
    await git(dir, 'update-ref', `refs/tf/undelivered/${pr.head}`, 'HEAD');
  }
  const file = path.join(dir, PULL_REQUEST_STATE_FILE);
  const state = JSON.parse(await readFile(file, 'utf8')) as object;
  await writeFile(file, `${JSON.stringify({ ...state, state: 'stopped' })}\n`);
};

export const pullRequestImplementor = ({ github, pr, agent, stopAgent, cwd = '.' }: PullRequestContext): Implementor<PullRequestState, Action> => ({
  DISABLE_AUTOMERGE: async () => {
    await gh.disableAutoMerge(github, pr);
  },
  // No pull request waits on Kevin, so a draft goes ready first: GitHub refuses auto-merge on drafts (#1233).
  SET_TO_AUTOMERGE: async () => {
    if (pr.draft) {
      await gh.markReady(github, pr.nodeId);
    }
    await gh.enableAutoMerge(github, { ...pr, draft: false });
  },
  AGENT: agent,
  STOP_AGENT: async () => {
    if (stopAgent) {
      await stopPullRequestAgent(cwd, pr, stopAgent);
    }
  },
  // The pane shows it; whether an agent should start on it is #1274's follow-up.
  STUCK: nothing,
  WAIT: nothing,
});

export interface PullRequestAgentContext {
  github: GitHub;
  repo: string;
  cwd: string;
  pr: PullRequestRef & { labels?: string[] };
  launch: AgentTarget['launch'];
  runCi?: boolean;
}

// Only an issue's PR has a body tf wrote, so only that one follows its branch (#1188).
const ISSUE_BRANCH = /^issue-(?<issue>\d+)$/;

// A run-ci PR fixes a failing main. Its agent is the fixer, so like an issue's it never rests on a comment (#1663).
export const pullRequestAgent = ({ github, repo, cwd, pr, launch, runCi = false }: PullRequestAgentContext): AgentTarget => {
  const issue = ISSUE_BRANCH.exec(pr.head)?.groups?.issue;
  const fixer = runCi || (pr.labels?.includes(gh.RUN_CI_LABEL) ?? false);
  return {
    github,
    repo,
    cwd,
    number: pr.number,
    branch: pr.head,
    from: pr.head,
    stateFile: PULL_REQUEST_STATE_FILE,
    launch,
    // A push to a merged PR's branch leaves the PR merged at its old head, so nobody would read those commits (#1806).
    deliver: async dir => {
      if (await gh.pullRequestMerged(github, repo, pr.number)) {
        await git(dir, 'update-ref', `refs/tf/undelivered/${pr.head}`, 'HEAD');
        return;
      }
      const body = issue ? await pullRequestBody(dir, Number(issue)) : undefined;
      await push(dir, pr.head);
      if (body !== undefined) {
        await gh.updatePullRequestBody(github, repo, pr.number, body);
      }
    },
    delivered: dir => pushed(dir, pr.head),
    keepStateFile: false,
    pushesEarly: async () => fixer,
    ...(fixer ? { restarts: true, ...(issue ? { blockedOn: Number(issue) } : {}) } : {}),
  };
};

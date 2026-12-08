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

// Finished on its own after its PR merged, so no tick of the open PR delivers its commits (#1894). STOP_AGENT does, and
// marks it stopped, so it counts once.
export const pullRequestAgentUndelivered = async (cwd: string, branch: string) => {
  const dir = await agentWorktree(cwd, branch);
  const state = await readFile(path.join(dir, PULL_REQUEST_STATE_FILE), 'utf8').then(
    text => JSON.parse(text) as { state?: string; finished?: boolean },
    () => undefined,
  );
  if (state?.state !== 'complete' || state.finished) {
    return false;
  }
  // Commits already in main, as when delivered by hand, need no follow-up.
  return (await git(dir, 'rev-list', '--count', `origin/${branch}..HEAD`, '^origin/main').then(Number, () => 0)) > 0;
};

export interface PullRequestRef {
  number: number;
  nodeId: string;
  draft: boolean;
  head: string;
  merged?: boolean;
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

// Only an issue's PR has a body tf wrote, so only that one follows its branch (#1188).
const ISSUE_BRANCH = /^issue-(?<issue>\d+)$/;

// A push to a merged PR's branch leaves the PR merged at its old head, so nobody would read those commits (#1806). They
// go to a PR of their own into main instead (#1883).
const deliverAfterMerge = async (github: GitHub, repo: string, dir: string, pr: PullRequestRef, issue: string | undefined) => {
  const branch = `after-pr-${pr.number}`;
  const subjects = await git(dir, 'log', '--no-merges', '--format=- %s', `origin/${pr.head}..HEAD`).catch(() => '');
  const body = [`Commits #${pr.number}'s agent made after it merged.`, subjects, issue ? `Refs #${issue}` : ''].filter(Boolean).join('\n\n');
  await push(dir, branch);
  await gh.openPullRequest(github, repo, { head: branch, base: 'main', title: `Follow up #${pr.number}`, body });
};

// The commits it made that its merged or closed PR lacks are kept. A merged PR's also go to a PR of their own into
// main, as DELIVER sends them (#1886). It is marked stopped first, so a failed delivery is not retried every tick.
const stopPullRequestAgent = async (github: GitHub, repo: string, cwd: string, pr: PullRequestRef, stop: (name: string) => void) => {
  const dir = await agentWorktree(cwd, pr.head);
  stop(`pr #${pr.number}`);
  const ahead = await git(dir, 'rev-list', '--count', `origin/${pr.head}..HEAD`).then(Number, () => 1);
  if (ahead > 0) {
    await git(dir, 'update-ref', `refs/tf/undelivered/${pr.head}`, 'HEAD');
  }
  const file = path.join(dir, PULL_REQUEST_STATE_FILE);
  const state = JSON.parse(await readFile(file, 'utf8')) as object;
  await writeFile(file, `${JSON.stringify({ ...state, state: 'stopped' })}\n`);
  if (ahead > 0 && pr.merged) {
    await deliverAfterMerge(github, repo, dir, pr, ISSUE_BRANCH.exec(pr.head)?.groups?.issue);
  }
};

export const pullRequestImplementor = ({ github, repo, pr, agent, stopAgent, cwd = '.' }: PullRequestContext): Implementor<PullRequestState, Action> => ({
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
      await stopPullRequestAgent(github, repo, cwd, pr, stopAgent);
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
    deliver: async dir => {
      if (await gh.pullRequestMerged(github, repo, pr.number)) {
        await deliverAfterMerge(github, repo, dir, pr, issue);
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

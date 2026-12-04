import * as gh from "twilight-gh";
import type { PullRequestState } from "twilight-pull-request-machine";
import type { Implementor } from "twilight-state-machine";
import { type Action, type GitHub, nothing, push, pushed } from "./action.js";
import type { AgentTarget } from "./agent.js";

export const PULL_REQUEST_STATE_FILE = ".state/pr/agent.json";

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
}

export const pullRequestImplementor = ({ github, pr, agent }: PullRequestContext): Implementor<PullRequestState, Action> => ({
  MARK_READY: async () => { await gh.approvePullRequest(github, pr.nodeId); },
  // Does nothing until the GitHub call lands (#913).
  DISABLE_AUTOMERGE: nothing,
  SET_TO_AUTOMERGE: async () => { await gh.enableAutoMerge(github, pr); },
  AGENT: agent,
  WAIT: nothing,
});

export interface PullRequestAgentContext {
  github: GitHub;
  repo: string;
  cwd: string;
  pr: PullRequestRef;
  launch: AgentTarget["launch"];
}

export const pullRequestAgent = ({ github, repo, cwd, pr, launch }: PullRequestAgentContext): AgentTarget => ({
  github,
  repo,
  cwd,
  number: pr.number,
  branch: pr.head,
  from: pr.head,
  stateFile: PULL_REQUEST_STATE_FILE,
  launch,
  deliver: async dir => { await push(dir, pr.head); },
  delivered: dir => pushed(dir, pr.head),
  keepStateFile: false,
});

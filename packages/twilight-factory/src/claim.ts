import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentStateFile } from 'twilight-agent-machine';
import * as gh from 'twilight-gh';
import { agentWorktree, issueBranch } from './agent-worktree.js';
import { ISSUE_STATE_FILE } from './implementors/issue.js';
import { PULL_REQUEST_STATE_FILE } from './implementors/pull-request.js';
import { signedIn } from './state.js';

// tf restarts a finished agent only on a change to its issue, and a comment is one; the label alone is not (#1164).
// `started`: the pane already started the agent, and a comment would restart it once it ends (#1250).
const RECLAIM = 'Claimed again: tf starts a new agent on this issue.';
// An issue whose agent delivered to a still-open PR, such as a failing-main fix, has nothing to redo on the issue; the
// PR's agent is the one to start again, and a comment on the PR does that (#1668).
const RECLAIM_PR = 'Claimed again: tf starts a new agent on this pull request.';

const readState = (file: string) =>
  readFile(file, 'utf8').then(
    text => JSON.parse(text) as AgentStateFile,
    () => undefined,
  );

const states = async (cwd: string, number: number) => {
  const dir = await agentWorktree(cwd, issueBranch(number));
  return Promise.all([readState(path.join(dir, ISSUE_STATE_FILE)), readState(path.join(dir, PULL_REQUEST_STATE_FILE))]);
};

type Connect = (cwd: string) => Promise<{ github: ReturnType<typeof gh.client>; repo: string }>;

// Throws when GitHub refuses, for a caller that answers with the error: the loop, for the review site (#2105).
export const claim = async (cwd: string, number: number, connect: Connect = signedIn, started = false) => {
  const { github, repo } = await connect(cwd);
  await gh.addLabel(github, repo, number, 'claim');
  if (started) {
    return;
  }
  const [issue, pullRequest] = await states(cwd, number).catch(() => [undefined, undefined]);
  if (issue?.state === 'working' || pullRequest?.state === 'working') {
    return;
  }
  const open = issue?.state === 'complete' ? (await gh.issuePullRequests(github, repo, number).catch(() => [])).find(({ merged }) => !merged) : undefined;
  if (open) {
    await gh.commentOnIssue(github, repo, open.number, RECLAIM_PR);
    return;
  }
  if (issue?.finished === true) {
    await gh.commentOnIssue(github, repo, number, RECLAIM);
  }
};

export const claimIssue = async (cwd: string, number: number, connect: Connect = signedIn, started = false) => {
  try {
    await claim(cwd, number, connect, started);
  } catch (error) {
    process.stderr.write(`tf: couldn't claim #${number}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
};

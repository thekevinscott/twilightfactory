/**
 * An issue with a new comment and its pull request with conflicts can both reach START_AGENT in one tick (#1499). They share one worktree, so only one agent may start there.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { type AgentTarget, agentImplementor } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { checkout, fakeGitHub, repo } from './fakes.ts';

/** Two agents in one worktree would fight over the same files. The second start sees the first one's claim and launches nothing. */
test('In one tick, an issue with a new comment and its PR with conflicts start one agent in the worktree, not two', async () => {
  const { cwd } = checkout();
  const started: string[] = [];
  // Like the mod: the state file says working a moment after the request.
  const launch = (kind: string) => async (_dir: string, stateFile: string) => {
    started.push(kind);
    await sleep(50);
    writeFileSync(stateFile, `${JSON.stringify({ state: 'working', tries: 1, pid: process.pid })}\n`);
  };
  const shared = { github: fakeGitHub().github, repo, cwd, number: 12, deliver: async () => undefined, delivered: async () => false };
  const issue: AgentTarget = {
    ...shared,
    branch: 'issue-12',
    from: 'main',
    stateFile: '.state/agent/agent.json',
    launch: launch('issue'),
    keepStateFile: true,
  };
  const pullRequest: AgentTarget = {
    ...shared,
    number: 40,
    branch: 'issue-12',
    from: 'issue-12',
    stateFile: '.state/pr/agent.json',
    launch: launch('pr'),
    keepStateFile: false,
  };
  await agentImplementor(issue).CREATE_WORKTREE();
  const prState = path.join(cwd, '.worktrees', 'issue-12', '.state', 'pr', 'agent.json');
  mkdirSync(path.dirname(prState), { recursive: true });
  writeFileSync(prState, `${JSON.stringify({ state: 'not-started', tries: 0 })}\n`);

  await Promise.all([agentImplementor(issue).START_AGENT(), agentImplementor(pullRequest).START_AGENT()]);

  expect(started).toHaveLength(1);
});

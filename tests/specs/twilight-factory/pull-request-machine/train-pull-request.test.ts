/**
 * The train machine owns `train` and its fix trains, `train-fix-<N>`. tf starts no pull-request agent on their pull
 * requests, since an agent's push could land on a train the machine just rebuilt (#2005).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { AgentRequest } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, git, repo } from '../implementors/fakes.ts';
import { github, mod, pr } from './pull-request-tick-fakes.ts';

const trainView = async () => ({ train: true, culprits: new Map() });

/**
 * A train or fix-train pull request that conflicts with main would start an agent on any other pull request. Here tf
 * waits instead: no agent, no worktree, and its auto-merge stays as it was, on or off (#2005).
 */
test.each([
  ['train', true],
  ['train', false],
  ['train-fix-1944', true],
  ['train-fix-1944', false],
])('A conflicting pull request from %s, auto-merge %s, starts no agent and keeps its auto-merge', async (head, autoMerge) => {
  const { cwd } = checkout();
  git(cwd, 'push', '-q', 'origin', `main:${head}`);
  const fake = github({ mergeable: 'dirty' });
  const started: AgentRequest[] = [];
  const state = await tickPullRequest({ github: fake.github, repo, cwd, requests: mod(started), trainView }, pr({ head, autoMerge }));
  expect(state).toBe('WAIT');
  expect(started).toEqual([]);
  expect(existsSync(path.join(cwd, '.worktrees', head))).toBe(false);
});

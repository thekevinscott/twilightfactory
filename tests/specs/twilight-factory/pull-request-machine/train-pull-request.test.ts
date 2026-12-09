import { existsSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { AgentRequest } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, git, repo } from '../implementors/fakes.ts';
import { github, mod, pr } from './pull-request-tick-fakes.ts';

// #2005: the train machine owns train and its fix trains; an agent's push could land on a train it just rebuilt.

const trainView = async () => ({ train: true, culprits: new Map() });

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

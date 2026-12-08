import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { claimIssue } from '../../../packages/twilight-factory/src/claim.ts';
import { checkout, fakeGitHub, repo } from './implementors/fakes.ts';

// #1250: the pane's `a` key starts the agent itself, then claims the issue. A "Claimed again" comment there counts as a
// change, so tf started a second agent on #1125 once the first finished, instead of delivering its commits.
// #1463: there is no complete label left to drop.

afterEach(() => {
  process.exitCode = undefined;
});

test('Claiming an issue whose agent the pane already started posts no comment and touches no label but claim', async () => {
  const { cwd } = checkout();
  const file = path.join(cwd, '.worktrees', 'issue-12', '.state', 'agent', 'agent.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ state: 'complete', tries: 1, finished: true }));
  const { github, requests } = fakeGitHub(({ method, url }) => (method === 'POST' && url.endsWith('/labels') ? [{ name: 'claim' }] : {}));
  await claimIssue(cwd, 12, async () => ({ github, repo }), true);
  expect(requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual(['POST /repos/owner/name/issues/12/labels']);
});

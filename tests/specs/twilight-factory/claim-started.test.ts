/**
 * Claiming an issue whose agent the pane's `a` key already started. A "Claimed again" comment there counted as a change, so tf
 * started a second agent on #1125 once the first finished, instead of delivering its commits (#1250).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { claimIssue } from '../../../packages/twilight-factory/src/claim.ts';
import { checkout, fakeGitHub, repo } from './implementors/fakes.ts';

afterEach(() => {
  process.exitCode = undefined;
});

/** With the agent already started, claiming only adds the `claim` label. There is no complete label left to drop (#1463). */
test('Claiming an issue whose agent the pane already started posts no comment and touches no label but claim', async () => {
  const { cwd } = checkout();
  const file = path.join(cwd, '.worktrees', 'issue-12', '.state', 'agent', 'agent.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ state: 'complete', tries: 1, finished: true }));
  const { github, requests } = fakeGitHub(({ method, url }) => (method === 'POST' && url.endsWith('/labels') ? [{ name: 'claim' }] : {}));
  await claimIssue(cwd, 12, async () => ({ github, repo }), true);
  expect(requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual(['POST /repos/owner/name/issues/12/labels']);
});

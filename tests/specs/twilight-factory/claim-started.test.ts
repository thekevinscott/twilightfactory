import { afterEach, expect, test } from 'vitest';
import { claimIssue } from '../../../packages/twilight-factory/src/claim.ts';
import { fakeGitHub, repo } from './implementors/fakes.ts';

// #1250: the pane's `a` key starts the agent itself, then claims the issue. A "Claimed again" comment there counts as a
// change, so tf started a second agent on #1125 once the first finished, instead of delivering its commits.

afterEach(() => { process.exitCode = undefined; });

test('Claiming an issue whose agent the pane already started posts no comment and drops complete', async () => {
  const { github, requests } = fakeGitHub(({ method, url }) =>
    method === 'POST' && url.endsWith('/labels') ? [{ name: 'claim' }, { name: 'complete' }] : {});
  await claimIssue('/nowhere', 12, async () => ({ github, repo }), true);
  expect(requests.filter(({ method, url }) => method === 'POST' && url.endsWith('/issues/12/comments'))).toEqual([]);
  expect(requests.filter(({ method, url }) => method === 'DELETE' && url.endsWith('/issues/12/labels/complete'))).toHaveLength(1);
});

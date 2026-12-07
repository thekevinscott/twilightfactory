import { afterEach, expect, test } from 'vitest';
import { claimIssue } from '../../../packages/twilight-factory/src/claim.ts';
import { targetLastChange } from '../../../packages/twilight-factory/src/implementors/agent.ts';
import { fakeGitHub, repo } from './implementors/fakes.ts';

// #1164: re-claiming a finished issue must start a new agent, which only a change on the target does. A comment is one.

afterEach(() => { process.exitCode = undefined; });

const claimWith = async (labels: string[]) => {
  const { github, requests } = fakeGitHub(({ method, url }) =>
    method === 'POST' && url.endsWith('/labels') ? labels.map(name => ({ name })) : {});
  await claimIssue('/nowhere', 12, async () => ({ github, repo }));
  return requests.filter(({ method, url }) => method === 'POST' && url.endsWith('/issues/12/comments'));
};

test('Claiming an issue its agent finished comments on it, so tf starts a new agent', async () => {
  const comments = await claimWith(['claim', 'complete']);
  expect(comments).toHaveLength(1);
  const body = String(comments[0]?.body?.body);
  expect(targetLastChange([{ body, createdAt: '2026-12-07T00:00:00Z' }])).toBe('2026-12-07T00:00:00Z');
});

test('Claiming an issue no agent finished posts no comment', async () => {
  expect(await claimWith(['claim'])).toEqual([]);
});

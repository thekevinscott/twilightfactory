/**
 * Re-claiming an issue whose agent finished must start a new agent. Only a change on the target does that, and a comment is one
 * (#1164). With no complete label, the agent's state file says it finished (#1463).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { claimIssue } from '../../../packages/twilight-factory/src/claim.ts';
import { targetLastChange } from '../../../packages/twilight-factory/src/implementors/agent.ts';
import { checkout, fakeGitHub, repo } from './implementors/fakes.ts';

afterEach(() => {
  process.exitCode = undefined;
});

const claimWith = async (state: object | undefined) => {
  const { cwd } = checkout();
  if (state) {
    const file = path.join(cwd, '.worktrees', 'issue-12', '.state', 'agent', 'agent.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(state));
  }
  const { github, requests } = fakeGitHub(({ method, url }) => (method === 'POST' && url.endsWith('/labels') ? [{ name: 'claim' }] : {}));
  await claimIssue(cwd, 12, async () => ({ github, repo }));
  return requests.filter(({ method, url }) => method === 'POST' && url.endsWith('/issues/12/comments'));
};

/** The comment counts as a change on the issue, so tf sees a new last change and starts a fresh agent. */
test('Claiming an issue its agent finished comments on it, so tf starts a new agent', async () => {
  const comments = await claimWith({ state: 'complete', tries: 1, finished: true });
  expect(comments).toHaveLength(1);
  const body = String(comments[0]?.body?.body);
  expect(targetLastChange([{ body, createdAt: '2026-12-07T00:00:00Z' }])).toBe('2026-12-07T00:00:00Z');
});

/** No state file, or an agent still working, means nothing to restart, so claiming leaves the issue quiet. */
test('Claiming an issue no agent finished posts no comment', async () => {
  expect(await claimWith(undefined)).toEqual([]);
  expect(await claimWith({ state: 'working', tries: 1 })).toEqual([]);
});

// #1668: a failing-main fix whose agent finished with its PR still open has nothing new on the issue; its PR's agent is
// the one to start again, and a comment on the PR does that.
const openPullRequest = {
  data: {
    repository: {
      issue: {
        closedByPullRequestsReferences: {
          nodes: [
            { number: 40, url: 'https://github.com/o/r/pull/40', headRefName: 'issue-12', headRefOid: 'abc', merged: false, closed: false, isDraft: false },
          ],
        },
      },
    },
  },
};

const claimWithPullRequest = async (state: object) => {
  const { cwd } = checkout();
  const file = path.join(cwd, '.worktrees', 'issue-12', '.state', 'agent', 'agent.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state));
  const { github, requests } = fakeGitHub(({ method, url }) => {
    if (url.endsWith('/graphql')) {
      return openPullRequest;
    }
    return method === 'POST' && url.endsWith('/labels') ? [{ name: 'claim' }] : {};
  });
  await claimIssue(cwd, 12, async () => ({ github, repo }));
  return requests.filter(({ method, url }) => method === 'POST' && /\/issues\/\d+\/comments$/.test(url));
};

/** The comment lands on PR #40 rather than the issue, and counts as a change there, so tf restarts the PR's agent (#1668). */
test('Claiming an issue whose agent is done and whose PR is open comments on the PR, so tf restarts its agent', async () => {
  const comments = await claimWithPullRequest({ state: 'complete', tries: 1 });
  expect(comments.map(({ url }) => url.replace(/.*\/issues\//, ''))).toEqual(['40/comments']);
  const body = String(comments[0]?.body?.body);
  expect(targetLastChange([{ body, createdAt: '2026-12-08T00:00:00Z' }])).toBe('2026-12-08T00:00:00Z');
});

/** A working agent needs no nudge, so claiming posts nothing on its PR. */
test('Claiming an issue whose agent is working posts nothing on its open PR', async () => {
  expect(await claimWithPullRequest({ state: 'working', tries: 1 })).toEqual([]);
});

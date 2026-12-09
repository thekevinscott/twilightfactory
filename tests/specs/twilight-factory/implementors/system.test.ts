/**
 * tf's actions for each state of the system machine (packages/state-machines/system/README.md), mapped in #779.
 */
import { expect, test } from 'vitest';
import { systemImplementor } from '../../../../packages/twilight-factory/src/implementors/system.ts';
import { fakeGitHub, repo } from './fakes.ts';

const run = {
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  createdAt: '2026-12-03T12:00:00Z',
  headSha: 'abcdef0123',
  displayTitle: 'Tests (plain)',
  url: 'https://github.com/owner/name/actions/runs/7',
};

const implementor = (github = fakeGitHub()) => systemImplementor({ github: github.github, dispatcher: github.github, repo, head: 'abcdef0123', lastRun: run });

/** A state the machine can return with no action behind it would stop tf's CI on main, so the map must be complete. */
test('It has an action for every state of the system machine', () => {
  expect(Object.keys(implementor()).toSorted()).toEqual(['GO', 'STOP']);
});

/** The commit status on the head is how tf knows that head was already tested, so it dispatches once per head and stores nothing of its own. */
test('GO dispatches tests.yml on main and marks the head', async () => {
  const github = fakeGitHub(() => []);
  await implementor(github).GO();
  const posts = github.requests.filter(({ method }) => method === 'POST');
  expect(posts.map(({ url }) => new URL(url).pathname)).toEqual([
    '/repos/owner/name/actions/workflows/tests.yml/dispatches',
    '/repos/owner/name/statuses/abcdef0123',
  ]);
  expect(posts[0]?.body).toMatchObject({ ref: 'main' });
});

/** STOP runs while a run is in flight or the head was tested. It may read, but must not dispatch or write anything. */
test('STOP changes nothing', async () => {
  const github = fakeGitHub(() => []);
  await implementor(github).STOP();
  expect(github.requests.filter(({ method }) => method !== 'GET')).toEqual([]);
});

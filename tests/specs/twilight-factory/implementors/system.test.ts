import { expect, test } from 'vitest';
import { systemImplementor } from '../../../../packages/twilight-factory/src/implementors/system.ts';
import { fakeGitHub, repo } from './fakes.ts';

// #779: tf acts on each state of the system machine (packages/state-machines/system/README.md).

const run = {
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  createdAt: '2026-12-03T12:00:00Z',
  headSha: 'abcdef0123',
  displayTitle: 'Tests (plain)',
  url: 'https://github.com/owner/name/actions/runs/7',
};

const failedRun = fakeGitHub(({ url }) => {
  if (url.includes('/actions/runs/7/jobs')) {
    return {
      jobs: [
        { id: 70, name: 'specs (1)', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] },
        { id: 71, name: 'specs (2)', conclusion: 'cancelled', steps: [{ name: 'Run tests', conclusion: 'cancelled' }] },
        { id: 72, name: 'lint', conclusion: 'success', steps: [] },
      ],
    };
  }
  if (url.includes('/check-runs/71/annotations')) {
    return [{ message: 'The job has exceeded the maximum execution time of 15m0s' }];
  }
  if (url.includes('/check-runs/')) { return []; }
  if (url.endsWith('/issues')) { return { number: 9, html_url: 'https://github.com/owner/name/issues/9' }; }
  return [];
});

const implementor = (github = fakeGitHub()) =>
  systemImplementor({ github: github.github, dispatcher: github.github, repo, head: 'abcdef0123', lastRun: run });

test('It has an action for every state of the system machine', () => {
  expect(Object.keys(implementor()).toSorted()).toEqual(['FILE_ISSUE', 'GO', 'STOP']);
});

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

test('STOP does nothing', async () => {
  const github = fakeGitHub();
  await implementor(github).STOP();
  expect(github.requests).toEqual([]);
});

test('FILE_ISSUE files an issue labeled red and claim that names each failed job, its conclusion and its annotations', async () => {
  await implementor(failedRun).FILE_ISSUE();
  const filed = failedRun.requests.find(({ method, url }) => method === 'POST' && url.endsWith('/issues'));
  expect(filed?.body?.labels).toEqual(['red', 'claim']);
  expect(filed?.body?.title).toContain('abcdef0');
  const body = String(filed?.body?.body);
  expect(body).toContain(run.url);
  expect(body).toContain('specs (1)');
  expect(body).toContain('failure');
  expect(body).toContain('specs (2)');
  expect(body).toContain('cancelled');
  expect(body).toContain('The job has exceeded the maximum execution time');
  expect(body).not.toContain('lint');
});

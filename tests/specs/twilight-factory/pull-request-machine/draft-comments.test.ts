import { expect, test } from 'vitest';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

// #1182: Kevin's comments on a draft start its agent, the same as on a ready pull request.

const draft = (): OpenPullRequest => ({
  number: 42,
  nodeId: 'PR_42',
  draft: true,
  head: 'issue-1182',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/42',
  autoMerge: false,
  labels: [],
});

const github = (comments: object[]) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/reviews')) { return []; }
    if (/\/pulls\/\d+$/.test(pathname)) { return { mergeable_state: 'clean' }; }
    if (pathname.endsWith('/comments')) { return comments; }
    if (pathname.includes('/commits/')) { return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } }; }
    return {};
  });

test('A comment on an unapproved draft after tf last pushed starts its agent', async () => {
  const fake = github([{ body: 'Rename it first', created_at: '2026-12-02T00:00:00Z' }]);
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, draft())).toBe('AGENT');
});

test('A comment on an unapproved draft that tf answered with a push leaves it waiting', async () => {
  const fake = github([{ body: 'Rename it first', created_at: '2026-11-30T00:00:00Z' }]);
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, draft())).toBe('WAIT');
});

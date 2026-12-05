import { expect, test } from 'vitest';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

// #1050: GitHub left a CLEAN pull request with auto-merge on unmerged for hours. tf merges one that has sat clean a while.

const pr: OpenPullRequest = {
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/40',
  autoMerge: true,
  labels: [],
};

const github = (mergeable: string, updatedAt: string) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (/\/pulls\/\d+$/.test(pathname)) { return { mergeable_state: mergeable, updated_at: updatedAt }; }
    if (pathname.endsWith('/comments')) { return []; }
    return {};
  });

const queries = (requests: Request[]) => requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query));

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

test('A clean pull request with auto-merge on that has sat unmerged for hours gets merged', async () => {
  const fake = github('clean', hoursAgo(18));
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr)).toBe('MERGE');
  expect(queries(fake.requests)).toEqual([expect.stringContaining('mergePullRequest')]);
});

test('A clean pull request with auto-merge on that changed a minute ago waits for GitHub to merge it', async () => {
  const fake = github('clean', hoursAgo(1 / 60));
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr)).toBe('WAIT');
  expect(queries(fake.requests)).toEqual([]);
});

test('A pull request still blocked on its checks waits, however long it has sat', async () => {
  const fake = github('blocked', hoursAgo(18));
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr)).toBe('WAIT');
  expect(queries(fake.requests)).toEqual([]);
});

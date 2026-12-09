/** No pull request waits on Kevin, so an open draft goes ready with auto-merge on, approved or not (#1233). */
import { expect, test } from 'vitest';
import { type OpenPullRequest, tickPullRequest, tickPullRequests } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

const draft = (): OpenPullRequest => ({
  number: 41,
  nodeId: 'PR_41',
  draft: true,
  head: 'issue-1233',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/41',
  autoMerge: false,
  labels: [],
});

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/reviews')) {
      return [];
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.endsWith('/pulls')) {
      return [
        {
          number: 41,
          node_id: 'PR_41',
          head: { ref: 'issue-1233', sha: 'abc' },
          base: { ref: 'main' },
          html_url: 'u',
          draft: true,
          auto_merge: null,
          labels: [],
        },
      ];
    }
    return {};
  });

const mutations = (requests: Request[]) => requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query));

/** A draft can't auto-merge, so it is marked ready first and auto-merge goes on after. */
test('A draft with no review is marked ready, then set to auto-merge', async () => {
  const fake = github();
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, draft())).toBe('SET_TO_AUTOMERGE');
  const [ready, autoMerge] = mutations(fake.requests);
  expect(ready).toMatch(/markPullRequestReady/);
  expect(autoMerge).toMatch(/enablePullRequestAutoMerge/);
});

/** Reviews no longer decide anything, so tf spends no request on them. */
test('A draft is never read for reviews', async () => {
  const fake = github();
  await tickPullRequest({ github: fake.github, repo, cwd: '.' }, draft());
  expect(fake.requests.filter(({ url }) => url.includes('/reviews'))).toEqual([]);
});

/** Drafts are part of the open pull requests tf ticks, not skipped. */
test('tf ticks open drafts, so each is marked ready and set to auto-merge', async () => {
  const fake = github();
  await tickPullRequests({ github: fake.github, repo, cwd: '.' }, (_number, error) => {
    throw error;
  });
  const queries = mutations(fake.requests);
  expect(queries.some(query => /markPullRequestReady/.test(query))).toBe(true);
  expect(queries.some(query => /enablePullRequestAutoMerge/.test(query))).toBe(true);
});

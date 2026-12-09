/**
 * The pull request tick reads every open pull request's conflicts in one GraphQL query. A pull request's REST answer
 * embeds the repository, which changes on every push to any branch, so its ETag never holds in a busy hour. A read per
 * open pull request per tick spent the rate limit (#1139).
 */
import { expect, test } from 'vitest';
import { tickPullRequests } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

const listed = (number: number) => ({
  number,
  node_id: `PR_${number}`,
  head: { ref: `b${number}`, sha: 'abc' },
  base: { ref: 'main' },
  html_url: `https://github.com/owner/name/pull/${number}`,
  draft: false,
  auto_merge: { merge_method: 'merge' },
  labels: [],
});

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls')) {
      return [listed(1), listed(2), listed(3)];
    }
    if (pathname.endsWith('/graphql')) {
      const nodes = [
        { number: 1, mergeable: 'MERGEABLE' },
        { number: 2, mergeable: 'CONFLICTING' },
        { number: 3, mergeable: 'UNKNOWN' },
      ];
      return { data: { repository: { pullRequests: { nodes } } } };
    }
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { mergeable_state: 'clean' };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    return {};
  });

/**
 * Three pull requests cost one conflict query and no single reads, and the conflicting one still goes to its agent's
 * first step.
 */
test('Ticking every open pull request reads their conflicts in one query, not one read each', async () => {
  const fake = github();
  const states = await tickPullRequests({ github: fake.github, repo, cwd: '.' }, (_number, error) => {
    throw error;
  });
  expect(states).toEqual([
    [1, 'WAIT'],
    [2, 'DISABLE_AUTOMERGE'],
    [3, 'WAIT'],
  ]);
  expect(fake.requests.filter(({ url }) => /\/pulls\/\d+$/.test(new URL(url).pathname))).toEqual([]);
  expect(fake.requests.filter(({ url, body }) => url.endsWith('/graphql') && !String(body?.query).includes('AutoMerge'))).toHaveLength(1);
});

/** One pull request whose tick fails must not stop the others; only a rate limit ends the pass (#1597). */
import { expect, test } from 'vitest';
import { tickPullRequests } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

const listed = (number: number) => ({
  number,
  node_id: `PR_${number}`,
  head: { ref: `b${number}`, sha: `sha${number}` },
  base: { ref: 'main' },
  html_url: `https://github.com/owner/name/pull/${number}`,
  draft: false,
  auto_merge: null,
  labels: [],
});

const isFor = (pathname: string, number: number) =>
  new RegExp(`/(?:issues|pulls)/${number}(?:/|$)`).test(pathname) || pathname.endsWith(`/commits/sha${number}`);

const github = (failTwo: () => Response) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (isFor(pathname, 2)) {
      return failTwo();
    }
    if (pathname.endsWith('/pulls')) {
      return [listed(1), listed(2), listed(3)];
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    return {};
  });

const autoMerged = (requests: Request[]) =>
  requests
    .filter(({ body }) => String(body?.query).includes('enablePullRequestAutoMerge'))
    .map(({ body }) => (body?.variables as { pullRequestId: string } | undefined)?.pullRequestId);

const touched = (requests: Request[], number: number) =>
  requests.some(({ url, body }) => isFor(new URL(url).pathname, number) || JSON.stringify(body ?? {}).includes(`PR_${number}`));

/**
 * A server error on #2 is reported once, and #1 and #3 still get auto-merge. With merge unset, since under trains tf
 * leaves a feeder's auto-merge off (#1802).
 */
test('A pull request whose reads fail is passed to onError once, and the others still get auto-merge', async () => {
  const fake = github(() => Response.json({ message: 'Server Error' }, { status: 500 }));
  const errors: [number, unknown][] = [];
  // With merge unset: under trains tf leaves a feeder's auto-merge off (#1802).
  await tickPullRequests({ github: fake.github, repo, cwd: '.', config: async () => ({}) }, (number, error) => {
    errors.push([number, error]);
  });
  expect(autoMerged(fake.requests)).toEqual(['PR_1', 'PR_3']);
  expect(errors.map(([number]) => number)).toEqual([2]);
});

/**
 * Last in the file: the rate limit pauses the token's pool until its reset.
 * Going on would only burn more requests that fail, so the pass stops and #3 is left alone.
 */
test('A rate limit on one pull request ends the pass before the next is ticked', async () => {
  const reset = String(Math.ceil(Date.now() / 1000) + 60);
  const fake = github(() =>
    Response.json(
      { message: 'API rate limit exceeded' },
      { status: 403, headers: { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset } },
    ),
  );
  const errors: [number, unknown][] = [];
  await expect(
    tickPullRequests({ github: fake.github, repo, cwd: '.' }, (number, error) => {
      errors.push([number, error]);
    }),
  ).rejects.toThrow(/rate limit/);
  expect(errors).toEqual([]);
  expect(touched(fake.requests, 3)).toBe(false);
});

import { expect, test } from 'vitest';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

// #1863: under merge = "train", the fixer's run-ci pull request still lands on its own once its run passes (#1701).

const fix = (): OpenPullRequest => ({
  number: 42,
  nodeId: 'PR_42',
  draft: false,
  head: 'issue-1863',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/42',
  autoMerge: false,
  labels: ['run-ci'],
});

const passed = { id: 7, head_sha: 'abc', status: 'completed', conclusion: 'success', created_at: '2026-12-08T10:00:00Z', updated_at: '2026-12-08T10:30:00Z' };

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/runs')) {
      return { total_count: 1, workflow_runs: [passed] };
    }
    if (pathname.endsWith('/reviews')) {
      return [];
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.endsWith('/pulls')) {
      return [];
    }
    return {};
  });

test('With merge = train, a run-ci pull request whose run passed is not a feeder and gets auto-merge', async () => {
  const fake = github();
  const trainView = async () => ({ train: true, culprits: new Map() });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.', trainView }, fix())).toBe('SET_TO_AUTOMERGE');
  const queries = fake.requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query));
  expect(queries.some(query => /enablePullRequestAutoMerge/.test(query))).toBe(true);
});

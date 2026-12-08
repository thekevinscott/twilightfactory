import { expect, test } from 'vitest';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

// #1707: GitHub doesn't always flag the "Main is green" gate as required, such as when a ruleset requires it.
// A pull request whose gate failed, or hasn't reported, waits for main; it isn't stuck.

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

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const github = (checks: object[]) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      return {
        data: {
          repository: {
            pr40: {
              number: 40,
              title: 'Fix the thing',
              body: 'Fixes #39',
              headRefOid: 'abc',
              isDraft: false,
              mergeable: 'MERGEABLE',
              mergeStateStatus: 'BLOCKED',
              autoMergeRequest: { enabledAt: minutesAgo(60) },
              labels: { nodes: [] },
              closingIssuesReferences: { nodes: [{ number: 39 }] },
              commits: { nodes: [{ commit: { committedDate: minutesAgo(90), statusCheckRollup: { contexts: { nodes: checks } } } }] },
            },
          },
        },
      };
    }
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { mergeable_state: 'blocked' };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    return {};
  });

const tick = (fake: ReturnType<typeof github>) => ({ github: fake.github, repo, cwd: '.' });

test('A pull request blocked for an hour while its "Main is green" check failed is not stuck', async () => {
  const fake = github([{ __typename: 'CheckRun', name: 'Main is green', conclusion: 'FAILURE', completedAt: minutesAgo(30), isRequired: false }]);
  expect(await tickPullRequest(tick(fake), pr)).toBe('WAIT');
});

test('A pull request blocked for an hour with no check reported on its head is not stuck', async () => {
  const fake = github([]);
  expect(await tickPullRequest(tick(fake), pr)).toBe('WAIT');
});

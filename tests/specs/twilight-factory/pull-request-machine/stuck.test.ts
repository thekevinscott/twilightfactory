/**
 * GitHub blocks a pull request with auto-merge on and its required checks passing, for a reason tf can't see, such as
 * a ruleset that wants signed commits. Past a few minutes of that, the pull request is stuck (#1274).
 */
import { expect, test } from 'vitest';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

const pr = (extra: Partial<OpenPullRequest> = {}): OpenPullRequest => ({
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/40',
  autoMerge: true,
  labels: [],
  ...extra,
});

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

interface Blocked {
  mergeStateStatus?: string;
  enabledAt?: string;
  conclusion?: string;
}

const details = ({ mergeStateStatus = 'BLOCKED', enabledAt = minutesAgo(60), conclusion = 'SUCCESS' }: Blocked) => ({
  data: {
    repository: {
      pr40: {
        number: 40,
        title: 'Fix the thing',
        body: 'Fixes #39',
        headRefOid: 'abc',
        isDraft: false,
        mergeable: 'MERGEABLE',
        mergeStateStatus,
        autoMergeRequest: { enabledAt },
        labels: { nodes: [] },
        closingIssuesReferences: { nodes: [{ number: 39 }] },
        commits: {
          nodes: [
            {
              commit: {
                committedDate: minutesAgo(90),
                statusCheckRollup: {
                  contexts: {
                    nodes: [
                      { __typename: 'CheckRun', name: 'Main is green', conclusion, completedAt: minutesAgo(30), isRequired: true },
                      { __typename: 'CheckRun', name: 'lint', conclusion: 'FAILURE', completedAt: minutesAgo(30), isRequired: false },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    },
  },
});

const github = (blocked: Blocked = {}) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      return details(blocked);
    }
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { mergeable_state: 'blocked' };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    return {};
  });

// With merge unset: under trains a feeder's auto-merge stays off, so it is never stuck (#1802).
const tick = (fake: ReturnType<typeof github>) => ({ github: fake.github, repo, cwd: '.', config: async () => ({}) });

/** An hour blocked with nothing tf can see in the way is stuck. A failed check that isn't required doesn't count. */
test('A pull request GitHub has blocked for an hour, with auto-merge on and its required checks passing, is stuck', async () => {
  const fake = github();
  expect(await tickPullRequest(tick(fake), pr())).toBe('STUCK');
});

/** GitHub takes a moment to merge after auto-merge goes on, so a short block is not stuck. */
test('A pull request blocked for only a minute since auto-merge went on is not stuck yet', async () => {
  const fake = github({ enabledAt: minutesAgo(1) });
  expect(await tickPullRequest(tick(fake), pr())).toBe('WAIT');
});

/** A failed required check explains the block, so tf doesn't call it stuck. */
test('A pull request blocked by a required check that failed is not stuck', async () => {
  const fake = github({ conclusion: 'FAILURE' });
  expect(await tickPullRequest(tick(fake), pr())).toBe('WAIT');
});

/** A clean merge state is no block at all. */
test('A pull request GitHub can merge is not stuck', async () => {
  const fake = github({ mergeStateStatus: 'CLEAN' });
  expect(await tickPullRequest(tick(fake), pr())).toBe('WAIT');
});

/** Turning auto-merge back on comes before calling it stuck. */
test('A stuck pull request with auto-merge off gets it back on', async () => {
  const fake = github();
  expect(await tickPullRequest(tick(fake), pr({ autoMerge: false }))).toBe('SET_TO_AUTOMERGE');
});

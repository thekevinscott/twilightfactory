import { expect, test } from 'vitest';
import { type OpenPullRequest, ownTestsFailed } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

// #1200: an agent starts on a run-ci PR's failed run only once "Main is green" holds the PR on it.
// A run the gate passed, for failing only what main fails (#1048), merges; an agent on it would race that merge.

const pr: OpenPullRequest = {
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/40',
  autoMerge: true,
  labels: ['run-ci'],
};

const failedRun = { id: 1, status: 'completed', conclusion: 'failure', head_sha: 'abc', updated_at: '2026-12-02T00:00:00Z' };
const gate = (conclusion: string, completedAt: string) => ({ name: 'Main is green', status: 'completed', conclusion, completed_at: completedAt });

const github = (checkRuns: object[]) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/actions/workflows/tests.yml/runs')) { return { total_count: 1, workflow_runs: [failedRun] }; }
    if (pathname.endsWith('/check-runs')) { return { total_count: checkRuns.length, check_runs: checkRuns }; }
    if (pathname.endsWith('/comments')) { return []; }
    if (pathname.includes('/commits/')) { return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } }; }
    return {};
  });

test('A run-ci pull request whose failed run "Main is green" then passed waits', async () => {
  const fake = github([gate('success', '2026-12-02T00:05:00Z')]);
  expect(await ownTestsFailed(fake.github, repo, pr)).toBe(false);
});

test('A run-ci pull request whose failed run "Main is green" then failed counts it', async () => {
  const fake = github([gate('failure', '2026-12-02T00:05:00Z')]);
  expect(await ownTestsFailed(fake.github, repo, pr)).toBe(true);
});

test('A run-ci pull request whose failed run "Main is green" has not judged since it finished waits', async () => {
  const fake = github([gate('failure', '2026-12-01T12:00:00Z')]);
  expect(await ownTestsFailed(fake.github, repo, pr)).toBe(false);
});

test('"Main is green"\'s newest verdict decides over an older one', async () => {
  const fake = github([gate('failure', '2026-12-02T00:05:00Z'), gate('success', '2026-12-02T00:10:00Z')]);
  expect(await ownTestsFailed(fake.github, repo, pr)).toBe(false);
});

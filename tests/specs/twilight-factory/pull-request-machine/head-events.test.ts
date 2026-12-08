import { expect, test } from 'vitest';
import {
  addCheck,
  addHead,
  addRun,
  type OpenPullRequest,
  ownTestsFailed,
  pullRequestFacts,
} from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

// #1402: a run-ci pull request's own run, its "Main is green" verdict and its commit dates come from gh's events
// instead of reads on each tick.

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

const run = (status: string, conclusion: string) => ({
  id: 7,
  status,
  conclusion,
  createdAt: '2026-12-01T23:00:00Z',
  headSha: 'abc',
  displayTitle: 'Tests (plain)',
  url: 'https://github.com/owner/name/actions/runs/7',
  updatedAt: '2026-12-02T00:00:00Z',
});

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/actions/workflows/tests.yml/runs')) {
      return { total_count: 1, workflow_runs: [{ id: 7, status: 'in_progress', conclusion: null, head_sha: 'abc', updated_at: '2026-12-01T23:30:00Z' }] };
    }
    if (pathname.endsWith('/check-runs')) {
      return { total_count: 0, check_runs: [] };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return {};
  });

const reads = (requests: Request[]) => requests.map(({ url }) => new URL(url).pathname).filter(path => /\/actions\/|\/check-runs|\/commits\//.test(path));

test("A run-ci pull request's failed run, its gate and its head commit come from events, with no read", async () => {
  const fake = github();
  const facts = pullRequestFacts();
  addHead(facts, { number: 40, headSha: 'abc', committedAt: '2026-12-01T00:00:00Z', base: 'main', baseSha: 'm1', baseCommittedAt: '2026-11-30T00:00:00Z' });
  addRun(facts, { number: 40, run: run('completed', 'failure') });
  addCheck(facts, { number: 40, headSha: 'abc', check: { id: 9, name: 'Main is green', conclusion: 'failure', completedAt: '2026-12-02T00:05:00Z' } });
  expect(await ownTestsFailed(fake.github, repo, pr, undefined, facts)).toBe(true);
  expect(reads(fake.requests)).toEqual([]);
});

test("A pull request's run is read once, and its end comes from an event", async () => {
  const fake = github();
  const facts = pullRequestFacts();
  expect(await ownTestsFailed(fake.github, repo, pr, undefined, facts)).toBe(false);
  expect(await ownTestsFailed(fake.github, repo, pr, undefined, facts)).toBe(false);
  expect(reads(fake.requests).filter(path => path.includes('/actions/'))).toHaveLength(1);
  addRun(facts, { number: 40, run: run('completed', 'failure') });
  addCheck(facts, { number: 40, headSha: 'abc', check: { id: 9, name: 'Main is green', conclusion: 'failure', completedAt: '2026-12-02T00:05:00Z' } });
  expect(await ownTestsFailed(fake.github, repo, pr, undefined, facts)).toBe(true);
  expect(reads(fake.requests).filter(path => path.includes('/actions/'))).toHaveLength(1);
});

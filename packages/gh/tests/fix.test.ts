/**
 * Specs for fixPassed, which tells whether main's head is the latest fix's code and that fix's own run passed, so main counts as green without a new run
 * (#498).
 */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const repo = 'owner/name';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const pull = (number: number, merged_at: string | null, labels: string[], sha: string) => ({
  number,
  merged_at,
  labels: labels.map(name => ({ name })),
  head: { sha },
});

const apiRun = (id: number, head_sha: string, status: string, conclusion: string | null) => ({
  id,
  status,
  conclusion,
  created_at: '2026-12-02T01:00:00Z',
  head_sha,
  display_title: 'Tests (plain)',
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
});

// Main's head mmm is the merge of fix branch fff, with the same tree; old fix ooo has another tree.
const trees: Record<string, string> = { mmm: 't1', fff: 't1', ooo: 't0' };

const fake = (pulls: ReturnType<typeof pull>[], runsBySha: Record<string, unknown[]>, asked: string[] = []) => {
  const fetch = async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    const labels = searchParams.get('labels');
    asked.push(labels === null ? pathname : `${pathname}?labels=${labels}`);
    const commit = pathname.match(/\/git\/commits\/(?<sha>\w+)$/)?.groups?.sha;
    if (commit) {
      return json({ sha: commit, tree: { sha: trees[commit] }, parents: [] });
    }
    const pulled = pulls.find(({ number }) => pathname.endsWith(`/pulls/${number}`));
    if (pulled) {
      return json(pulled);
    }
    if (pathname.endsWith('/issues')) {
      const labeled = pulls.filter(listed => listed.labels.some(({ name }) => name === labels));
      return json(labeled.map(({ number, merged_at }) => ({ number, pull_request: { merged_at } })));
    }
    const runs = runsBySha[searchParams.get('head_sha') ?? ''] ?? [];
    return json({ total_count: runs.length, workflow_runs: runs });
  };
  return gh.client('token', { request: { fetch } });
};

const fixes = [
  pull(1, '2026-12-01T00:00:00Z', ['run-ci'], 'ooo'),
  pull(2, '2026-12-02T00:00:00Z', ['run-ci'], 'fff'),
  pull(3, '2026-12-03T00:00:00Z', [], 'xxx'),
  pull(4, null, ['run-ci'], 'yyy'),
];

/** The fix's run on the same tree is proof enough, so main skips a duplicate run. */
test.skip("fixPassed is true when the latest fix's own run passed on main's head code", async () => {
  const github = fake(fixes, { fff: [apiRun(6, 'fff', 'completed', 'success')] });
  expect(await gh.fixPassed(github, repo, 'mmm')).toBe(true);
});

/** A failed fix run proves nothing, so main still needs its own. */
test.skip("fixPassed is false when the latest fix's own run failed", async () => {
  const github = fake(fixes, { fff: [apiRun(6, 'fff', 'completed', 'failure')] });
  expect(await gh.fixPassed(github, repo, 'mmm')).toBe(false);
});

/** A run still going hasn't passed yet. */
test.skip("fixPassed is false while the latest fix's own run is going", async () => {
  const github = fake(fixes, { fff: [apiRun(6, 'fff', 'in_progress', null)] });
  expect(await gh.fixPassed(github, repo, 'mmm')).toBe(false);
});

/** The fix's run only counts for main when main's head holds the same code. */
test.skip("fixPassed is false when main's head is not the latest fix's code", async () => {
  const github = fake([pull(1, '2026-12-01T00:00:00Z', ['run-ci'], 'ooo')], { ooo: [apiRun(6, 'ooo', 'completed', 'success')] });
  expect(await gh.fixPassed(github, repo, 'mmm')).toBe(false);
});

/** With nothing to borrow from, main needs its own run. */
test.skip('fixPassed is false with no merged fix', async () => {
  const github = fake([pull(3, '2026-12-03T00:00:00Z', [], 'fff')], { fff: [apiRun(6, 'fff', 'completed', 'success')] });
  expect(await gh.fixPassed(github, repo, 'mmm')).toBe(false);
});

/**
 * Listing every closed pull request ran to megabytes and once stalled the state read past the mod's 30s limit, so the query asks only for merged run-ci
 * ones (#836).
 */
test.skip('fixPassed asks GitHub only for merged run-ci pull requests', async () => {
  const asked: string[] = [];
  const github = fake(fixes, { fff: [apiRun(6, 'fff', 'completed', 'success')] }, asked);
  expect(await gh.fixPassed(github, repo, 'mmm')).toBe(true);
  expect(asked).not.toContain('/repos/owner/name/pulls');
  expect(asked).toContain('/repos/owner/name/issues?labels=run-ci');
});

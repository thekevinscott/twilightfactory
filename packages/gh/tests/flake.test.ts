/** Specs for passedElsewhere, which finds a passing tests.yml run on the same code as a failed one, a sign the failure was a flake (#437). */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const repo = 'owner/name';
const api = `https://api.github.com/repos/${repo}`;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const apiRun = (id: number, head_sha: string, conclusion: string, display_title = 'Tests (plain)') => ({
  id,
  status: 'completed',
  conclusion,
  created_at: '2026-11-23T11:00:00Z',
  head_sha,
  display_title,
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
});

const red: gh.Run = {
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  createdAt: '2026-11-23T12:00:00Z',
  headSha: 'aaa',
  displayTitle: 'Tests (plain)',
  url: `https://github.com/${repo}/actions/runs/7`,
};

// Merge commit aaa has parents ppp (main) and bbb (the branch head); aaa and bbb have the same tree.
const commits: Record<string, unknown> = {
  aaa: { sha: 'aaa', tree: { sha: 't1' }, parents: [{ sha: 'ppp' }, { sha: 'bbb' }] },
  bbb: { sha: 'bbb', tree: { sha: 't1' }, parents: [{ sha: 'ppp' }] },
  ppp: { sha: 'ppp', tree: { sha: 't0' }, parents: [] },
};

const fake = (runsBySha: Record<string, unknown[]>) => {
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    const { pathname, searchParams } = new URL(url);
    const commit = pathname.match(/\/git\/commits\/(?<sha>\w+)$/)?.groups?.sha;
    if (commit) {
      return json(commits[commit]);
    }
    const sha = searchParams.get('head_sha') ?? '';
    const runs = runsBySha[sha] ?? [];
    return json({ total_count: runs.length, workflow_runs: runs });
  };
  return { github: gh.client('token', { request: { fetch } }), requests };
};

/** A merge commit has the same tree as its branch head, so a pass on the branch counts for the merge. */
test.skip('passedElsewhere finds a passing tests.yml run on a parent with the same tree', async () => {
  const { github, requests } = fake({ bbb: [apiRun(6, 'bbb', 'success')] });
  expect(await gh.passedElsewhere(github, repo, red)).toEqual({
    id: 6,
    status: 'completed',
    conclusion: 'success',
    createdAt: '2026-11-23T11:00:00Z',
    headSha: 'bbb',
    displayTitle: 'Tests (plain)',
    url: `https://github.com/${repo}/actions/runs/6`,
  });
  expect(requests).toContain(`${api}/actions/workflows/tests.yml/runs?head_sha=bbb&status=success&per_page=100`);
  // ppp has another tree, so its runs are never read.
  expect(requests.some(url => url.includes('head_sha=ppp'))).toBe(false);
});

/** A rerun that passed on the failed commit itself also counts. */
test.skip('passedElsewhere finds a passing run on the red commit itself', async () => {
  const { github } = fake({ aaa: [apiRun(5, 'aaa', 'success')] });
  expect((await gh.passedElsewhere(github, repo, red))?.id).toBe(5);
});

/** A pass of another kind, or on other code, says nothing about this failure. */
test.skip('passedElsewhere is null when no run of the same kind passed on the same code', async () => {
  const { github } = fake({ aaa: [apiRun(7, 'aaa', 'success')], bbb: [apiRun(6, 'bbb', 'success', 'Tests (measured)')] });
  expect(await gh.passedElsewhere(github, repo, red)).toBeNull();
});

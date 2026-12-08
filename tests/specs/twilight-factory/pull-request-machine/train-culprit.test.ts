import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import * as tick from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, fakeGitHub, type Request, repo } from '../implementors/fakes.ts';

// #1733: once bisection narrows a train's failure to one pull request, tf marks it with a comment that names the run.
// That pull request's agent starts with the run's log in its worktree, and it stays out of trains until new commits.

const run = { id: 7, status: 'completed', conclusion: 'failure', created_at: '2026-12-02T00:00:00Z', head_sha: 'train', display_title: 'Tests', html_url: 'https://github.com/owner/name/actions/runs/7' };

const culprit = {
  id: 1,
  body: '<!-- tf:culprit run=7 -->\nTrain run https://github.com/owner/name/actions/runs/7 failed, and bisection narrowed it to this pull request.',
  created_at: '2026-12-02T01:00:00Z',
  user: { type: 'User' },
};

const log = ['##[group]Run tests', '× tests/specs/tab.test.ts > shows the tab', "AssertionError: expected 'one' to be 'two'"]
  .map(line => `2026-12-02T00:00:00.000Z ${line}`)
  .join('\n');

const pr: tick.OpenPullRequest = {
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/40',
  autoMerge: false,
  labels: [],
};

// Answers by the end of the request's path; `headDate` is when the pull request's head was committed.
const github = (headDate: string) => {
  const routes: [string, unknown][] = [
    ['/pulls/40', { number: 40, html_url: pr.url, head: { ref: 'fix-thing', sha: 'abc' }, base: { ref: 'main' }, labels: [] }],
    ['/issues/40/comments', [culprit]],
    ['/actions/runs/7', run],
    ['/actions/runs/7/jobs', { total_count: 1, jobs: [{ id: 70, name: 'test (1)', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }] }],
    ['/actions/jobs/70/logs', log],
    ['/check-runs/70/annotations', []],
    ['/actions/workflows/tests.yml/runs', { total_count: 0, workflow_runs: [] }],
  ];
  return fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.includes('/commits/')) { return { sha: 'abc', commit: { committer: { date: headDate } } }; }
    return routes.find(([end]) => pathname.endsWith(end))?.[1] ?? {};
  });
};

test("A train's culprit pull request gets its agent started with the failed run's log in its worktree", async () => {
  const { cwd } = checkout();
  const fake = github('2026-12-01T00:00:00Z');
  const input = await tick.pullRequestInput({ github: fake.github, repo, cwd }, pr);
  expect(input).toMatchObject({ trainCulprit: true, agentWorking: false });
  const prompt = await agentPrompt(fake.github, repo, 'pr', 40, cwd);
  const file = path.join(cwd, '.worktrees', 'fix-thing', '.state', 'pr', 'failed-run.log');
  expect(existsSync(file)).toBe(true);
  expect(readFileSync(file, 'utf8')).toContain("AssertionError: expected 'one' to be 'two'");
  expect(prompt).toContain('.state/pr/failed-run.log');
  expect(prompt).toContain(run.html_url);
});

test("A train's culprit pull request is in no train until it has new commits", async () => {
  const { cwd } = checkout();
  const before = github('2026-12-01T00:00:00Z');
  expect(await tick.trainCulprit?.({ github: before.github, repo }, pr)).toBe(true);
  const after = github('2026-12-03T00:00:00Z');
  const pushed = { ...pr, headSha: 'def' };
  expect(await tick.trainCulprit?.({ github: after.github, repo }, pushed)).toBe(false);
  expect((await tick.pullRequestInput({ github: after.github, repo, cwd }, pushed)).trainCulprit).toBe(false);
});

import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import { fakeGitHub, type Request, repo } from './fakes.ts';

// #1844: under #1701 a run-ci PR merges only once its own run passes in full, so its agent's prompt says so and lists
// every failure in that run, not only those main's last run lacks (#1664).

const run = {
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-12-01T00:00:00Z',
  head_sha: 'abc',
  display_title: 'Tests',
  html_url: 'https://github.com/owner/name/actions/runs/7',
};
const beyond = 'tests/specs/state/json.test.ts > It reads the file';
const onMainToo = 'tests/specs/tests-due-failed.test.ts > It waits';
const log = [`FAIL ${beyond}`, 'AssertionError: expected 1 to be 2', `FAIL ${onMainToo}`, 'AssertionError: expected 3 to be 4'].join('\n');

const answers: [string, unknown][] = [
  [
    '/pulls/40',
    {
      number: 40,
      html_url: 'https://github.com/owner/name/pull/40',
      head: { ref: 'fix-thing', sha: 'abc' },
      base: { ref: 'main' },
      labels: [{ name: 'run-ci' }],
    },
  ],
  ['/comments', []],
  ['/actions/workflows/tests.yml/runs', { total_count: 1, workflow_runs: [run] }],
  [
    '/actions/runs/7/jobs',
    { total_count: 1, jobs: [{ id: 70, name: 'tests (1/8)', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }] },
  ],
  ['/actions/jobs/70/logs', log],
  ['/check-runs/70/annotations', [{ message: 'expected 1 to be 2' }]],
  ['/commits/abc/check-runs', { total_count: 1, check_runs: [{ id: 91, name: 'Main is green' }] }],
  ['/check-runs/91/annotations', [{ title: 'Failures beyond main', message: beyond }]],
];

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    return answers.find(([suffix]) => pathname.endsWith(suffix))?.[1] ?? {};
  });

test("A run-ci pull request's prompt says it merges only once its own run passes in full", async () => {
  const prompt = await agentPrompt(github().github, repo, 'pr', 40);
  expect(prompt).toMatch(/merges only once[^.]*run passes in full/i);
  expect(prompt).not.toMatch(/blocks on these/i);
  expect(prompt).not.toMatch(/fails nothing beyond main's last run/i);
});

test("A run-ci pull request's prompt lists every failure in its run, main's included", async () => {
  const prompt = await agentPrompt(github().github, repo, 'pr', 40);
  expect(prompt).toContain(beyond);
  expect(prompt).toContain(onMainToo);
  expect(prompt).not.toMatch(/main's last run doesn't have/i);
});

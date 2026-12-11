/** Specs for the plain gh functions tf calls: reading runs, starting a run and filing an issue (#32). */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const repo = 'owner/name';
const api = 'https://api.github.com';

interface Request {
  method: string;
  url: string;
  body?: unknown;
}

// An Octokit client whose requests are recorded and answered in turn from `responses`.
const fakeSequence = (responses: [unknown, number][]) => {
  const requests: Request[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const [response, status] = responses[requests.length] ?? [null, 500];
    requests.push({
      method: init.method ?? 'GET',
      url,
      ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
    });
    return new Response(status === 204 ? null : JSON.stringify(response), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { github: gh.client('token', { request: { fetch } }), requests };
};
const fake = (response: unknown, status = 200) => fakeSequence([[response, status]]);

const apiRun = (display_title: string, id = 1, conclusion: string | null = 'success') => ({
  id,
  status: 'completed',
  conclusion,
  created_at: '2026-11-24T10:00:00Z',
  head_sha: 'abcdef0123',
  display_title,
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
});
const run = (displayTitle: string, id = 1, conclusion = 'success'): gh.Run => ({
  id,
  status: 'completed',
  conclusion,
  createdAt: '2026-11-24T10:00:00Z',
  headSha: 'abcdef0123',
  displayTitle,
  url: `https://github.com/${repo}/actions/runs/${id}`,
});
const cancelledJob = [{ jobs: [{ id: 20, conclusion: 'cancelled' }] }, 200] as [unknown, number];
const annotations = (message: string) => [[{ message }, { message: 'The operation was canceled.' }], 200] as [unknown, number];
const timeout = annotations('The job has exceeded the maximum execution time of 30m0s');
const manualCancel = annotations('The run was canceled by @someone.');

/** GitHub calls a job timeout a cancellation. tf needs it told apart from a run cancelled by hand. */
test('recentRuns reads a run cancelled by a job timeout as timed_out', async () => {
  const { github } = fakeSequence([
    [{ workflow_runs: [apiRun('Tests (plain)', 3, 'cancelled'), apiRun('Tests (plain)', 2, 'cancelled'), apiRun('Tests (plain)', 1)] }, 200],
    cancelledJob,
    timeout,
    cancelledJob,
    manualCancel,
  ]);
  expect(await gh.recentRuns(github, repo)).toEqual([run('Tests (plain)', 3, 'timed_out'), run('Tests (plain)', 2, 'cancelled'), run('Tests (plain)', 1)]);
});

/** Both run kinds dispatch on main, with the kind as the input the workflow names its run by. */
test.for(['plain', 'measured'] as const)('startRun starts a %s run on main', async kind => {
  const { github, requests } = fake(null, 204);
  await gh.startRun(github, repo, kind);
  expect(requests).toEqual([
    {
      method: 'POST',
      url: `${api}/repos/owner/name/actions/workflows/${gh.WORKFLOW}/dispatches`,
      body: { ref: 'main', inputs: { kind } },
    },
  ]);
});

/** A failed run's issue links back to the run, so whoever picks it up starts from the failure. */
test('fileIssue opens a red issue pointing at the run', async () => {
  const { github, requests } = fake({ number: 9 }, 201);
  await gh.fileIssue(github, repo, run('Tests (plain)', 7, 'failure'));
  expect(requests).toEqual([
    {
      method: 'POST',
      url: `${api}/repos/owner/name/issues`,
      body: {
        labels: [gh.RED_LABEL],
        title: 'main is red at abcdef0',
        body: `Tests (plain) failed: https://github.com/${repo}/actions/runs/7`,
      },
    },
  ]);
});

/** An API error rejects instead of being swallowed, so tf can tell a call failed. */
test('an API error rejects', async () => {
  const { github } = fake({ message: 'Bad credentials' }, 401);
  await expect(gh.recentRuns(github, repo)).rejects.toThrow('Bad credentials');
});

/**
 * A train retries a failed spec up to 3 times (#3532), so a flaky test can pass a train without anyone seeing it fail.
 * Kevin asked that tf pull the logs and file a bug for any test that fails and then passes (#3541): one open bug per
 * test, with the spec's name, the failure message and links to the run and job. These specs run `tf run` against a
 * fixture of GitHub's answers and read what tf sends to GitHub.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

const API = 'api.github.com/repos/thekevinscott/twilightfactory';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const fixture = (given: Record<string, unknown>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-flaky-bugs-'));
  const all = {
    [`${API}/issues.json`]: [],
    [`${API}/pulls.json`]: [],
    [`${API}/commits/HEAD.json`]: { sha: 'abc' },
    [`${API}/actions/workflows/tests.yml/runs.json`]: { total_count: 0, workflow_runs: [] },
    ...given,
  };
  for (const [file, answer] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), typeof answer === 'string' ? answer : JSON.stringify(answer));
  }
  return dir;
};

const loop = (cwd: string, fixtureDir: string, log: string) => {
  const env = {
    ...process.env,
    ...proxyEnv(fixtureDir, log),
    GH_TOKEN: 'gho_flaky_bugs',
    TF_WATCH_MS: '200',
    TF_POLL_MS: '200',
    TF_REFRESH_MS: '200',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: 'ignore' });
  started.push(child);
};

const poll = { timeout: 30_000, interval: 200 };

const now = new Date().toISOString();
const RUN_URL = 'https://github.com/thekevinscott/twilightfactory/actions/runs/51';
const JOB_URL = `${RUN_URL}/job/511`;
const TEST = 'tests/specs/pane.test.ts > The pane > shows the train';
const TITLE = `Flaky test: ${TEST}`;

// A train that passed: its one job's log names a test that failed and then passed on a retry.
const TRAIN = {
  id: 51,
  name: 'Train tests',
  path: '.github/workflows/train-tests.yml',
  event: 'pull_request',
  head_branch: 'train',
  head_sha: 'sha51',
  status: 'completed',
  conclusion: 'success',
  run_attempt: 1,
  pull_requests: [{ number: 12 }],
  display_title: 'Train tests',
  html_url: RUN_URL,
  created_at: now,
  run_started_at: now,
  updated_at: now,
};

const LOG = [
  '##[group]Run tests/docker/run.sh replay',
  ' ✓ tests/specs/pane.test.ts (2 tests) 1200ms',
  `FLAKY ${TEST}`,
  'AssertionError: expected "idle" to be "testing"',
  ' ❯ tests/specs/pane.test.ts:12:5',
  '⎯⎯⎯⎯⎯⎯⎯⎯',
  ' Test Files  1 passed (1)',
]
  .map(line => `2026-12-10T12:01:00.0000000Z ${line}`)
  .join('\n');

const GITHUB = {
  [`${API}/actions/runs.json`]: { total_count: 1, workflow_runs: [TRAIN] },
  [`${API}/actions/runs/51/jobs.json`]: {
    total_count: 1,
    jobs: [
      {
        id: 511,
        name: 'Train tests',
        status: 'completed',
        conclusion: 'success',
        html_url: JOB_URL,
        started_at: now,
        completed_at: now,
        steps: [{ name: 'Specs', status: 'completed', conclusion: 'success' }],
      },
    ],
  },
  [`${API}/actions/jobs/511/logs.json`]: LOG,
};

interface Sent {
  method: string;
  url: string;
  body: string;
}

const sent = (log: string, method: string, part: string) =>
  (requestLog(log) as Sent[]).filter(request => request.method === method && new URL(request.url).pathname.endsWith(part));

const bodyOf = (request: Sent | undefined) => JSON.parse(request?.body || '{}') as { title?: string; body?: string };

/** tf files a bug for each test a train's run passed only on a retry, and keeps one open bug per test (#3541). */
describe.skip('Flaky tests become bugs', () => {
  /** The bug names the spec, quotes the failure, and links the run and the job, so whoever fixes it can find the log. */
  test('A test that failed and then passed on a retry in a train gets a bug with its name, message and links', async () => {
    const { log } = await proxyRequests();
    loop(gitRepo(), fixture(GITHUB), log);

    await expect.poll(() => sent(log, 'POST', '/issues').length, poll).toBe(1);
    const issue = bodyOf(sent(log, 'POST', '/issues')[0]);
    expect(issue.title).toBe(TITLE);
    expect(issue.body).toContain('AssertionError: expected "idle" to be "testing"');
    expect(issue.body).toContain(RUN_URL);
    expect(issue.body).toContain(JOB_URL);
  }, 60_000);

  /** A test with an open bug gets the new run added to that bug, not a second bug. */
  test('A later flake of a test with an open bug adds to that bug instead of filing another', async () => {
    const { log } = await proxyRequests();
    const open = {
      number: 90,
      title: TITLE,
      body: 'Failed in an earlier train.',
      state: 'open',
      labels: [],
      user: { login: 'thekevinbot' },
      html_url: 'https://github.com/thekevinscott/twilightfactory/issues/90',
      created_at: now,
      updated_at: now,
      closed_at: null,
    };
    loop(gitRepo(), fixture({ ...GITHUB, [`${API}/issues.json`]: [open], [`${API}/issues/90/comments.json`]: [] }), log);

    await expect.poll(() => sent(log, 'POST', '/issues/90/comments').length, poll).toBe(1);
    const comment = bodyOf(sent(log, 'POST', '/issues/90/comments')[0]);
    expect(comment.body).toContain('AssertionError: expected "idle" to be "testing"');
    expect(comment.body).toContain(JOB_URL);
    expect(sent(log, 'POST', '/issues')).toEqual([]);
  }, 60_000);
});

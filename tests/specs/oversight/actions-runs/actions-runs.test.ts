/**
 * Every GitHub Actions run, kept in the checkout and queryable with dirsql (#2688). Kevin wants to work out from SQL how
 * many pull requests bring a bug that later needs fixing, against how many fail only on flaky tests. These specs run
 * `tf run` against a fixture of GitHub's answers and read the runs back through dirsql with tf's schema.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const DIRSQL = path.join(ROOT, 'packages/twilight-factory/node_modules/dirsql/dist/index.js');
const API = 'api.github.com/repos/thekevinscott/twilightfactory';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const fixture = (given: Record<string, unknown>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-actions-runs-'));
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
    GH_TOKEN: 'gho_actions_runs',
    TF_WATCH_MS: '200',
    TF_POLL_MS: '200',
    TF_REFRESH_MS: '200',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: 'ignore' });
  started.push(child);
};

// dirsql's CLI anchors globs at the schema link's target, not the checkout, so the query goes through its SDK as tf's does.
const QUERY = `
import { DirSQL } from ${JSON.stringify(DIRSQL)};
const db = new DirSQL({ root: process.cwd(), config: '.twilightfactory/dirsql.toml', noIgnore: true });
try { console.log(JSON.stringify(await db.query(process.argv[1]))); } finally { db.close(); }
`;

// One query over the checkout with tf's schema, as JSON rows; none while tf has not written its schema link yet.
const query = (cwd: string, sql: string): Record<string, unknown>[] => {
  try {
    return JSON.parse(execFileSync('node', ['--input-type=module', '-e', QUERY, sql], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return [];
  }
};

const poll = { timeout: 30_000, interval: 200 };

const now = new Date().toISOString();
const run = (id: number, fields: Record<string, unknown>) => ({
  id,
  name: 'Train tests',
  path: '.github/workflows/train-tests.yml',
  event: 'pull_request',
  head_branch: 'train-fix-12',
  head_sha: `sha${id}`,
  status: 'completed',
  conclusion: 'success',
  run_attempt: 1,
  pull_requests: [{ number: 12 }],
  display_title: 'Train tests',
  html_url: `https://github.com/thekevinscott/twilightfactory/actions/runs/${id}`,
  created_at: now,
  run_started_at: now,
  updated_at: now,
  ...fields,
});

const FAILED = run(31, { conclusion: 'failure' });
const GOING = run(32, {
  name: 'PR tests',
  path: '.github/workflows/pr-tests.yml',
  event: 'workflow_dispatch',
  head_branch: 'issue-7',
  status: 'in_progress',
  conclusion: null,
  pull_requests: [],
});

const LOG = [
  '##[group]Run just test',
  ' FAIL  tests/specs/pane.test.ts > The pane > shows the train',
  'AssertionError: expected "idle" to be "testing"',
  ' ❯ tests/specs/pane.test.ts:12:5',
  '',
  '##[error]Process completed with exit code 1.',
]
  .map(line => `2026-12-10T12:01:00.0000000Z ${line}`)
  .join('\n');

const GITHUB = {
  [`${API}/actions/runs.json`]: { total_count: 2, workflow_runs: [GOING, FAILED] },
  [`${API}/actions/runs/31/jobs.json`]: {
    total_count: 2,
    jobs: [
      {
        id: 310,
        name: 'build',
        status: 'completed',
        conclusion: 'success',
        started_at: now,
        completed_at: now,
        steps: [{ name: 'Build', status: 'completed', conclusion: 'success' }],
      },
      {
        id: 311,
        name: 'tests',
        status: 'completed',
        conclusion: 'failure',
        started_at: now,
        completed_at: now,
        steps: [{ name: 'Tests', status: 'completed', conclusion: 'failure' }],
      },
    ],
  },
  [`${API}/actions/jobs/311/logs.json`]: LOG,
};

/** tf writes each run it hears of from GitHub into the checkout, and dirsql's `runs`, `run_jobs` and `run_failures` tables read them (#2688). */
describe.skip('Actions runs in dirsql', () => {
  /**
   * A finished run comes with its jobs and its failing tests with their messages; a run still going has neither yet.
   * Both carry what the bug-rate query joins on: workflow, branch, commit, event and pull requests.
   */
  test("Each Actions run, its jobs and its failing tests can be queried with dirsql from tf's checkout", async () => {
    const { log } = await proxyRequests();
    const cwd = gitRepo();
    loop(cwd, fixture(GITHUB), log);

    await expect
      .poll(() => query(cwd, 'SELECT id, workflow, event, branch, sha, status, conclusion, pull_requests FROM runs ORDER BY id'), poll)
      .toEqual([
        {
          id: 31,
          workflow: 'train-tests.yml',
          event: 'pull_request',
          branch: 'train-fix-12',
          sha: 'sha31',
          status: 'completed',
          conclusion: 'failure',
          pull_requests: '[12]',
        },
        {
          id: 32,
          workflow: 'pr-tests.yml',
          event: 'workflow_dispatch',
          branch: 'issue-7',
          sha: 'sha32',
          status: 'in_progress',
          conclusion: null,
          pull_requests: '[]',
        },
      ]);
    expect(query(cwd, 'SELECT started, ended FROM runs WHERE id = 31')).toEqual([{ started: now, ended: now }]);
    await expect
      .poll(() => query(cwd, 'SELECT run, name, conclusion FROM run_jobs ORDER BY name'), poll)
      .toEqual([
        { run: 31, name: 'build', conclusion: 'success' },
        { run: 31, name: 'tests', conclusion: 'failure' },
      ]);
    const [failure] = query(cwd, 'SELECT run, job, test, message FROM run_failures');
    expect(failure).toMatchObject({ run: 31, job: 'tests', test: 'tests/specs/pane.test.ts > The pane > shows the train' });
    expect(failure?.message).toContain('AssertionError: expected "idle" to be "testing"');
  }, 60_000);

  /** Jobs and logs are read once per finished run, never on every poll, and not at all for a run still going: they share tf's rate limit. */
  test("tf reads a finished run's jobs once, and none of a run still going", async () => {
    const { log } = await proxyRequests();
    const cwd = gitRepo();
    loop(cwd, fixture(GITHUB), log);
    const reads = (part: string) => requestLog(log).filter(({ url }) => new URL(url).pathname.endsWith(part)).length;

    await expect.poll(() => query(cwd, 'SELECT run FROM run_failures'), poll).toEqual([{ run: 31 }]);
    const listed = reads('/actions/runs');
    await expect.poll(() => reads('/actions/runs'), poll).toBeGreaterThan(listed + 3);
    expect(reads('/actions/runs/31/jobs')).toBe(1);
    expect(reads('/actions/jobs/311/logs')).toBe(1);
    expect(reads('/actions/runs/32/jobs')).toBe(0);
  }, 60_000);
});

const LONG_AGO = '2026-12-01T12:00:00Z';
const OLD_FAILED = run(41, {
  head_branch: 'train',
  head_sha: 'sha41',
  conclusion: 'failure',
  created_at: LONG_AGO,
  run_started_at: LONG_AGO,
  updated_at: LONG_AGO,
});

const OLD_LOG = LOG.replace('shows the train', 'shows the old train');

// The newest runs leave the old train out, as when it is past GitHub's newest 100; only the failed runs list holds it.
const PAST = {
  [`${API}/actions/runs.json`]: { total_count: 1, workflow_runs: [GOING] },
  [`${API}/actions/runs?status=failure.json`]: { total_count: 1, workflow_runs: [OLD_FAILED] },
  [`${API}/actions/runs/41/jobs.json`]: {
    total_count: 1,
    jobs: [
      {
        id: 411,
        name: 'tests',
        status: 'completed',
        conclusion: 'failure',
        started_at: LONG_AGO,
        completed_at: LONG_AGO,
        steps: [{ name: 'Tests', status: 'completed', conclusion: 'failure' }],
      },
    ],
  },
  [`${API}/actions/jobs/411/logs.json`]: OLD_LOG,
};

/**
 * Runs that ended before tf saw them, such as every train from before #2688, get their failing tests read once too, so
 * past failed trains can be replayed from local data alone (#2913, #2564).
 */
describe.skip('Failed tests of past runs', () => {
  /** A failed run that ended long before tf started, and is not among the newest runs, still lands in `run_failures`. */
  test('A failed run that ended before tf started has its failing tests in dirsql', async () => {
    const { log } = await proxyRequests();
    const cwd = gitRepo();
    loop(cwd, fixture(PAST), log);

    await expect
      .poll(() => query(cwd, 'SELECT run, job, test FROM run_failures'), poll)
      .toEqual([{ run: 41, job: 'tests', test: 'tests/specs/pane.test.ts > The pane > shows the old train' }]);
    expect(query(cwd, 'SELECT id, branch, conclusion FROM runs WHERE id = 41')).toEqual([{ id: 41, branch: 'train', conclusion: 'failure' }]);
  }, 60_000);

  /** The backfill happens once: a restarted tf finds the failures on disk and reads no past run's jobs or logs again. */
  test("A restarted tf reads a past run's jobs no more", async () => {
    const { log } = await proxyRequests();
    const cwd = gitRepo();
    const github = fixture(PAST);
    loop(cwd, github, log);
    const reads = (part: string) => requestLog(log).filter(({ url }) => new URL(url).pathname.endsWith(part)).length;
    const failedLists = () => requestLog(log).filter(({ url }) => new URL(url).searchParams.get('status') === 'failure').length;

    await expect.poll(() => query(cwd, 'SELECT run FROM run_failures'), poll).toEqual([{ run: 41 }]);
    const lists = failedLists();
    for (const child of started.splice(0)) {
      child.kill('SIGKILL');
    }
    loop(cwd, github, log);
    await expect.poll(failedLists, poll).toBeGreaterThan(lists);
    const listed = reads('/actions/runs');
    await expect.poll(() => reads('/actions/runs'), poll).toBeGreaterThan(listed + 3);
    expect(reads('/actions/runs/41/jobs')).toBe(1);
    expect(reads('/actions/jobs/411/logs')).toBe(1);
  }, 90_000);
});

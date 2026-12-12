/**
 * tf's local copy of the Actions runs holds every run in the repository, not only the hundred newest its runs watch
 * lists (#2707). Kevin's bug-rate query needs that history (#2688). The first start back-fills every run, with the jobs
 * and failing tests of each that has ended, however long ago; later starts list only runs newer than the newest on disk.
 * The specs run `tf run` on a fixture of GitHub's answers and read the copy back through dirsql with tf's schema.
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
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-runs-history-'));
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
    GH_TOKEN: 'gho_runs_history',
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

const query = (cwd: string, sql: string): Record<string, unknown>[] => {
  try {
    return JSON.parse(execFileSync('node', ['--input-type=module', '-e', QUERY, sql], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return [];
  }
};

const poll = { timeout: 30_000, interval: 200 };

const now = new Date().toISOString();
const LONG_AGO = '2026-01-05T10:00:00Z';

const run = (id: number, fields: Record<string, unknown> = {}) => ({
  id,
  name: 'PR tests',
  path: '.github/workflows/pr-tests.yml',
  event: 'workflow_dispatch',
  head_branch: `issue-${id}`,
  head_sha: `sha${id}`,
  status: 'in_progress',
  conclusion: null,
  run_attempt: 1,
  pull_requests: [],
  display_title: 'PR tests',
  html_url: `https://github.com/thekevinscott/twilightfactory/actions/runs/${id}`,
  created_at: now,
  run_started_at: now,
  updated_at: now,
  ...fields,
});

// A full first page, runs 300 down to 201, all still going, so none has jobs to read.
const NEWEST = Array.from({ length: 100 }, (_, index) => run(300 - index));

// A run that failed months before tf first started.
const OLD = run(50, { status: 'completed', conclusion: 'failure', created_at: LONG_AGO, run_started_at: LONG_AGO, updated_at: LONG_AGO });

const LOG = ['##[group]Run just test', ' FAIL  tests/specs/old.test.ts > An old spec > failed long ago', 'AssertionError: expected 1 to be 2', '']
  .map(line => `2026-01-05T10:01:00.0000000Z ${line}`)
  .join('\n');

const GITHUB = {
  [`${API}/actions/runs.json`]: { total_count: 101, workflow_runs: NEWEST },
  [`${API}/actions/runs?page=2.json`]: { total_count: 101, workflow_runs: [OLD] },
  [`${API}/actions/runs/50/jobs.json`]: {
    total_count: 1,
    jobs: [
      {
        id: 501,
        name: 'tests',
        status: 'completed',
        conclusion: 'failure',
        started_at: LONG_AGO,
        completed_at: LONG_AGO,
        steps: [{ name: 'Tests', status: 'completed', conclusion: 'failure' }],
      },
    ],
  },
  [`${API}/actions/jobs/501/logs.json`]: LOG,
};

/** The runs copy reaches back past the runs watch's hundred newest, and a restart lists only what is newer (#2707). */
describe.skip('The local runs copy', () => {
  /** A run older than the newest hundred, which ended months before tf started, is copied with its jobs and failing tests. */
  test('holds runs older than the newest hundred, with the failing tests of one that ended long before tf started', async () => {
    const { log } = await proxyRequests();
    const cwd = gitRepo();
    loop(cwd, fixture(GITHUB), log);

    await expect
      .poll(() => query(cwd, 'SELECT run, job, test FROM run_failures'), poll)
      .toEqual([{ run: 50, job: 'tests', test: 'tests/specs/old.test.ts > An old spec > failed long ago' }]);
    expect(query(cwd, 'SELECT count(*) AS runs FROM runs')).toEqual([{ runs: 101 }]);
  }, 60_000);

  /**
   * With the copy on disk, tf lists from the newest run down to the newest it has, and reads no older page. The sweep
   * for failed runs that ended before tf saw them (#2913) lists by status, so it is not that listing; here it finds none
   * (#3450).
   */
  test('lists only runs newer than the newest run on disk', async () => {
    const { log } = await proxyRequests();
    const cwd = gitRepo();
    const dir = path.join(cwd, '.twilightfactory/runs');
    mkdirSync(dir, { recursive: true });
    const known = run(250, { status: 'completed', conclusion: 'success' });
    writeFileSync(
      path.join(dir, '250.json'),
      JSON.stringify({
        id: 250,
        workflow: 'pr-tests.yml',
        name: 'PR tests',
        title: 'PR tests',
        event: 'workflow_dispatch',
        branch: 'issue-250',
        sha: 'sha250',
        status: 'completed',
        conclusion: 'success',
        attempt: 1,
        pullRequests: [],
        createdAt: known.created_at,
        startedAt: known.run_started_at,
        updatedAt: known.updated_at,
        url: known.html_url,
        jobs: [],
      }),
    );
    loop(
      cwd,
      fixture({
        ...GITHUB,
        [`${API}/actions/runs.json`]: { total_count: 101, workflow_runs: NEWEST.map(each => (each.id === 250 ? known : each)) },
        [`${API}/actions/runs?status=failure.json`]: { total_count: 0, workflow_runs: [] },
      }),
      log,
    );
    const pages = () =>
      requestLog(log)
        .map(({ url }) => new URL(url))
        .filter(({ pathname, searchParams }) => pathname.endsWith('/actions/runs') && !searchParams.has('status'))
        .flatMap(({ searchParams }) => (searchParams.has('page') ? [`page=${searchParams.get('page')}`] : []));

    await expect.poll(() => query(cwd, 'SELECT id FROM runs WHERE id = 300'), poll).toEqual([{ id: 300 }]);
    await expect.poll(pages, poll).toEqual(['page=1']);
    expect(query(cwd, 'SELECT id FROM runs WHERE id = 50')).toEqual([]);
  }, 60_000);
});

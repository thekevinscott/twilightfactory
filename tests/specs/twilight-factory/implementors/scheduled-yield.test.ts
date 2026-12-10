/**
 * A workflow tf dispatches for a scheduled agent, such as the tests-flaky agent's flaky.yml, is not urgent: it gives way
 * to CI (#2644). GitHub Actions has no run priority, so tf is the priority layer. While a flaky run is going and a train's,
 * main's or a pull request's tests run starts, tf cancels the flaky run, and dispatches it again once CI is quiet, without
 * waiting another day. Each spec runs `tf run` on a repo of its own and reads the requests it sends.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

const API = 'api.github.com/repos/thekevinscott/twilightfactory';
const HOUR_MS = 60 * 60_000;
const MINUTE_MS = 60_000;

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

type Status = 'in_progress' | 'success' | 'cancelled';

const run = (id: number, workflow: string, at: string, status: Status) => ({
  id,
  status: status === 'in_progress' ? 'in_progress' : 'completed',
  conclusion: status === 'in_progress' ? null : status,
  created_at: at,
  run_started_at: at,
  updated_at: at,
  head_sha: 'abc',
  head_branch: 'main',
  path: `.github/workflows/${workflow}`,
  display_title: workflow,
  html_url: `https://github.com/thekevinscott/twilightfactory/actions/runs/${id}`,
});

const listing = (runs: unknown[]) => ({ total_count: runs.length, workflow_runs: runs });

interface Runs {
  flaky: { status: Status; ago: number };
  train: { status: Status; ago: number };
}

const write = (dir: string, answers: Record<string, unknown>) => {
  for (const [file, answer] of Object.entries(answers)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), JSON.stringify(answer));
  }
};

// GitHub's run listings: the newest flaky.yml run, 9, and the newest train run, each with its status and how long ago it
// started or ended.
const runListings = ({ flaky, train }: Runs) => {
  const flakyRun = run(9, 'flaky.yml', ago(flaky.ago), flaky.status);
  const trainRun = run(12, 'train-tests.yml', ago(train.ago), train.status);
  return {
    [`${API}/actions/workflows/flaky.yml/runs.json`]: listing([flakyRun]),
    [`${API}/actions/workflows/train-tests.yml/runs.json`]: listing([trainRun]),
    [`${API}/actions/runs.json`]: listing([trainRun, flakyRun].toSorted((a, b) => b.created_at.localeCompare(a.created_at))),
  };
};

const fixture = (runs: Runs) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-yield-fixture-'));
  write(dir, {
    [`${API}/issues.json`]: [],
    [`${API}/pulls.json`]: [],
    [`${API}/commits/HEAD.json`]: { sha: 'abc' },
    [`${API}/actions/workflows/tests.yml/runs.json`]: listing([]),
    [`${API}/actions/workflows/pr-tests.yml/runs.json`]: listing([]),
    [`${API}/actions/runs/9/jobs.json`]: { total_count: 0, jobs: [] },
    [`${API}/actions/runs/9/cancel.202.json`]: {},
    [`${API}/actions/workflows/flaky.yml/dispatches.204.json`]: {},
    ...runListings(runs),
  });
  return dir;
};

// GitHub's answer once the cancel took: the flaky run ended cancelled, and the train's tests ended `train` ago.
const cancelled = (dir: string, train: number) =>
  write(dir, runListings({ flaky: { status: 'cancelled', ago: train + MINUTE_MS }, train: { status: 'success', ago: train } }));

const GOING: Runs = { flaky: { status: 'in_progress', ago: 50 * MINUTE_MS }, train: { status: 'in_progress', ago: 45 * MINUTE_MS } };

// origin/main holds a tests-flaky agent that has tf dispatch flaky.yml. tf dispatched run 8 an hour ago, so run 9 is the
// one it asked for.
const repo = () => {
  const cwd = realpathSync(gitRepo());
  mkdirSync(path.join(cwd, 'agents', 'tests-flaky'), { recursive: true });
  writeFileSync(
    path.join(cwd, 'agents', 'tests-flaky', 'agent.json'),
    JSON.stringify({ name: 'tests-flaky', label: 'flaky', runs: 1, workflow: 'flaky.yml', dispatch: { n: 10 } }),
  );
  writeFileSync(path.join(cwd, 'agents', 'tests-flaky', 'system.md'), 'The tests-flaky agent.\n');
  writeFileSync(path.join(cwd, '.gitignore'), '.worktrees/\n');
  git(cwd, 'add', 'agents', '.gitignore');
  git(cwd, 'commit', '-q', '-m', 'agents');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const worktree = path.join(cwd, '.worktrees', 'agent-tests-flaky');
  git(cwd, 'worktree', 'add', '-q', worktree, '-b', 'agent-tests-flaky');
  mkdirSync(path.join(worktree, '.state', 'scheduled'), { recursive: true });
  writeFileSync(path.join(worktree, '.state', '.gitignore'), '*\n');
  writeFileSync(path.join(worktree, '.state', 'scheduled', 'agent.json'), JSON.stringify({ state: 'complete', tries: 0, due: ago(HOUR_MS), run: 8 }));
  return cwd;
};

const loop = async (fixtureDir: string) => {
  const { log } = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv(fixtureDir, log),
    GH_TOKEN: 'gho_scheduled_yield',
    TF_WATCH_MS: '500',
    TF_REFRESH_MS: '500',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: repo(), env, stdio: 'ignore' });
  started.push(child);
  const requests = () => requestLog(log);
  return {
    cancels: () => requests().filter(({ method, url }) => method === 'POST' && url.endsWith('/actions/runs/9/cancel')),
    dispatches: () => requests().filter(({ method, url }) => method === 'POST' && url.endsWith('/actions/workflows/flaky.yml/dispatches')),
    runReads: () => requests().filter(({ method, url }) => method === 'GET' && RUN_LISTING.test(url)),
  };
};

const RUN_LISTING = /\/actions\/(?:runs|workflows\/[^/]+\/runs)(?:\?|$)/;

const poll = { timeout: 30_000, interval: 100 };

/** A dispatched flaky run gives way to CI, which GitHub can't do itself: it has no run priority (#2644). */
describe('A scheduled agent whose dispatched run is not urgent', () => {
  /** A train's tests start while the flaky run is going, so tf cancels the flaky run to free the runners. */
  test('tf cancels its going flaky.yml run when a train run starts', async () => {
    const { cancels } = await loop(fixture(GOING));
    await expect.poll(() => cancels().length, poll).toBeGreaterThan(0);
  }, 60_000);

  /** With no CI run going, the flaky run takes nothing from anyone, so it runs on. */
  test('tf leaves its going flaky.yml run alone while no CI run is going', async () => {
    const { cancels, runReads } = await loop(
      fixture({ flaky: { status: 'in_progress', ago: 10 * MINUTE_MS }, train: { status: 'success', ago: 40 * MINUTE_MS } }),
    );
    await expect.poll(() => runReads().length, poll).toBeGreaterThan(3);
    expect(cancels()).toEqual([]);
  }, 60_000);

  /** A run tf cancelled is requeued: once CI has been quiet 30 minutes, tf dispatches it again, without waiting a day from the cancelled one. */
  test('tf dispatches flaky.yml again once CI is quiet after it cancelled the run', async () => {
    const dir = fixture(GOING);
    const { cancels, dispatches } = await loop(dir);
    await expect.poll(() => cancels().length, poll).toBeGreaterThan(0);
    cancelled(dir, 40 * MINUTE_MS);
    await expect.poll(() => dispatches().map(({ body }) => JSON.parse(body as string)), poll).toEqual([{ ref: 'main', inputs: { n: '10' } }]);
  }, 60_000);

  /** It gives way to CI on its requeue too: a CI run that ended 10 minutes ago holds the cancelled run back. */
  test('tf does not requeue the flaky.yml run it cancelled while CI ran 10 minutes ago', async () => {
    const dir = fixture(GOING);
    const { cancels, dispatches, runReads } = await loop(dir);
    await expect.poll(() => cancels().length, poll).toBeGreaterThan(0);
    cancelled(dir, 10 * MINUTE_MS);
    const seen = runReads().length;
    await expect.poll(() => runReads().length, poll).toBeGreaterThan(seen + 3);
    expect(dispatches()).toEqual([]);
  }, 60_000);

  /** A flaky run cancelled by someone else, or by a job's timeout, is not tf's to requeue: tf starts the agent on it as on any finished run. */
  test('tf does not requeue a cancelled flaky.yml run it did not cancel', async () => {
    const { dispatches, runReads } = await loop(
      fixture({ flaky: { status: 'cancelled', ago: 50 * MINUTE_MS }, train: { status: 'success', ago: 40 * MINUTE_MS } }),
    );
    await expect.poll(() => runReads().length, poll).toBeGreaterThan(3);
    expect(dispatches()).toEqual([]);
  }, 60_000);
});

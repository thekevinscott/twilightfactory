/**
 * Agents get GitHub data from tf, never the gh CLI (#1395). An agent whose agent.json asks for `runs` finds the last
 * tests runs, their jobs and the jobs' logs in its worktree when its run starts: main's tests.yml runs by default, the
 * runs of the workflow it names (#1682), or with `trains` the finished Train tests runs of train and the other trains
 * (#2087). Each spec runs `tf run` on a repo of its own and reads the files its agent's new run gets (#2370).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const API = 'api.github.com/repos/thekevinscott/twilightfactory';
const STATE_FILE = '.state/scheduled/agent.json';
// Fires once a year, so a spec knows the fire a run answers.
const YEARLY = '0 0 1 1 *';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// Each key a file under the fixture folder, each value its JSON answer.
const fixture = (answers: Record<string, unknown> = {}) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-scheduled-fixture-'));
  const all = {
    [`${API}/issues.json`]: [],
    [`${API}/pulls.json`]: [],
    // Main's head: the loop reads it each tick, and without an answer no agent's step runs.
    [`${API}/commits/HEAD.json`]: { sha: 'abc' },
    [`${API}/actions/workflows/tests.yml/runs.json`]: { total_count: 0, workflow_runs: [] },
    ...answers,
  };
  for (const [file, answer] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), JSON.stringify(answer));
  }
  return dir;
};

// origin/main holds each agent's folder.
const repoWith = (agents: Record<string, object>) => {
  const cwd = realpathSync(gitRepo());
  for (const [name, config] of Object.entries(agents)) {
    mkdirSync(path.join(cwd, 'agents', name), { recursive: true });
    writeFileSync(path.join(cwd, 'agents', name, 'agent.json'), JSON.stringify({ name, label: name, ...config }));
    writeFileSync(path.join(cwd, 'agents', name, 'system.md'), `The ${name} agent.\n`);
  }
  git(cwd, 'add', 'agents');
  git(cwd, 'commit', '-q', '-m', 'agents');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return cwd;
};

const worktree = (cwd: string, name: string) => path.join(cwd, '.worktrees', `agent-${name}`);

const stateOf = (cwd: string, name: string) => {
  const file = path.join(worktree(cwd, name), STATE_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
};

// `tf run` in `cwd`, ticking every `every` ms. Returns its journal so far.
const loop = (cwd: string, fixtureDir: string, log: string, every = 200) => {
  const env = {
    ...process.env,
    ...proxyEnv(fixtureDir, log),
    GH_TOKEN: 'gho_scheduled',
    TF_WATCH_MS: String(every),
    TF_REFRESH_MS: String(every),
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return () => output;
};

const poll = { timeout: 30_000, interval: 50 };

const RUN = {
  id: 7,
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-12-07T01:00:00Z',
  head_sha: 'abc',
  display_title: 'Tests (plain)',
  html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/7',
  run_started_at: '2026-12-07T01:00:00Z',
  updated_at: '2026-12-07T01:10:00Z',
};
const JOB = { id: 70, name: 'budget', status: 'completed', conclusion: 'success', started_at: '2026-12-07T01:00:00Z', completed_at: '2026-12-07T01:05:00Z' };
const SPEED = { cron: YEARLY, label: 'speed', runs: 2 };
const TESTS_RUNS = `${API}/actions/workflows/tests.yml/runs`;

const listing = (runs: unknown[]) => ({ total_count: runs.length, workflow_runs: runs });

const readRuns = (cwd: string, name: string, file = 'runs.json') => JSON.parse(readFileSync(path.join(worktree(cwd, name), '.state/runs', file), 'utf8'));

/** By default a scheduled agent that asks for runs reads main's tests.yml runs, their jobs and logs (#1564, #2370). */
describe.skip('runs of tests.yml on main', () => {
  /** tf writes runs.json, a jobs.json per run and a log per job under .state/runs/, so the speed agent can read timings without touching GitHub. */
  test("A new run of an agent that asks for runs gets main's last tests runs, their jobs and the job logs", async () => {
    const { log } = await proxyRequests();
    const cwd = repoWith({ 'tests-speed': SPEED });
    const github = fixture({
      [`${TESTS_RUNS}.json`]: listing([RUN]),
      [`${API}/actions/runs/7/jobs.json`]: { total_count: 1, jobs: [JOB] },
      [`${API}/actions/jobs/70/logs.json`]: 'tf start-up in ms: first status 300, ready 450',
    });
    loop(cwd, github, log, 3000);
    await expect.poll(() => stateOf(cwd, 'tests-speed'), poll).toMatchObject({ state: 'not-started' });
    expect(readRuns(cwd, 'tests-speed')).toMatchObject([{ id: 7, conclusion: 'success', headSha: 'abc' }]);
    expect(readRuns(cwd, 'tests-speed', '7/jobs.json')).toMatchObject([{ id: 70, name: 'budget', startedAt: JOB.started_at, completedAt: JOB.completed_at }]);
    expect(readFileSync(path.join(worktree(cwd, 'tests-speed'), '.state/runs/7/70.log'), 'utf8')).toContain('tf start-up in ms:');
  }, 60_000);

  /**
   * Job logs come from tf's local store, `.twilightfactory/job-logs/<job id>.log`, not from GitHub (#3393, #3273). A log
   * already in the store reaches the agent with no read of it, and one read from GitHub lands in the store.
   */
  test("A new run's job logs come from tf's store, and a log read from GitHub lands there", async () => {
    const { log } = await proxyRequests();
    const cwd = repoWith({ 'tests-speed': SPEED });
    const store = path.join(cwd, '.twilightfactory', 'job-logs');
    mkdirSync(store, { recursive: true });
    writeFileSync(path.join(store, '70.log'), 'tf start-up in ms: first status 111, ready 222');
    const second = { ...RUN, id: 8 };
    const github = fixture({
      [`${TESTS_RUNS}.json`]: listing([second, RUN]),
      [`${API}/actions/runs/7/jobs.json`]: { total_count: 1, jobs: [JOB] },
      [`${API}/actions/runs/8/jobs.json`]: { total_count: 1, jobs: [{ ...JOB, id: 80 }] },
      [`${API}/actions/jobs/70/logs.json`]: 'tf start-up in ms: first status 300, ready 450',
      [`${API}/actions/jobs/80/logs.json`]: 'tf start-up in ms: first status 333, ready 444',
    });
    loop(cwd, github, log, 3000);
    await expect.poll(() => stateOf(cwd, 'tests-speed'), poll).toMatchObject({ state: 'not-started' });
    expect(readFileSync(path.join(worktree(cwd, 'tests-speed'), '.state/runs/7/70.log'), 'utf8')).toBe('tf start-up in ms: first status 111, ready 222');
    expect(requestLog(log).filter(({ url }) => new URL(url).pathname.endsWith('/actions/jobs/70/logs'))).toEqual([]);
    expect(readFileSync(path.join(worktree(cwd, 'tests-speed'), '.state/runs/8/80.log'), 'utf8')).toBe('tf start-up in ms: first status 333, ready 444');
    expect(readFileSync(path.join(store, '80.log'), 'utf8')).toBe('tf start-up in ms: first status 333, ready 444');
  }, 60_000);

  /** With no runs on main, runs.json is an empty list and the run still starts (#1564). An empty history is not an error. */
  test('A new run of an agent that asks for runs starts when main has none', async () => {
    const { log } = await proxyRequests();
    const cwd = repoWith({ 'tests-speed': SPEED });
    loop(cwd, fixture(), log, 3000);
    await expect.poll(() => stateOf(cwd, 'tests-speed'), poll).toMatchObject({ state: 'not-started' });
    expect(readRuns(cwd, 'tests-speed')).toEqual([]);
  }, 60_000);

  /** A failed read must not leave a half-started run behind. No state file is written, so the next tick tries the whole step again. */
  test('A new run whose runs read fails leaves the state file as it was and is tried again on the next tick', async () => {
    const { log } = await proxyRequests();
    const cwd = repoWith({ 'tests-speed': SPEED });
    const github = fixture({
      [`${TESTS_RUNS}?per_page=2@1.500.json`]: { message: 'Server Error' },
      [`${TESTS_RUNS}?per_page=2@2.json`]: listing([RUN]),
      [`${API}/actions/runs/7/jobs.json`]: { total_count: 1, jobs: [JOB] },
      [`${API}/actions/jobs/70/logs.json`]: '',
    });
    const reads = () => requestLog(log).filter(({ url }) => url.includes('/tests.yml/runs') && new URL(url).searchParams.get('per_page') === '2');
    loop(cwd, github, log, 3000);
    await expect.poll(() => reads().length, poll).toBe(1);
    expect(existsSync(path.join(worktree(cwd, 'tests-speed'), STATE_FILE))).toBe(false);
    await expect.poll(() => stateOf(cwd, 'tests-speed'), poll).toMatchObject({ state: 'not-started', tries: 0 });
    expect(reads().length).toBeGreaterThanOrEqual(2);
  }, 60_000);

  /** Only agents that ask for runs pay for the Actions reads, which share tf's rate limit. */
  test('A new run of an agent that asks for no runs reads none', async () => {
    const { log } = await proxyRequests();
    const cwd = repoWith({ qa: { cron: YEARLY } });
    loop(cwd, fixture({ [`${TESTS_RUNS}.json`]: listing([RUN]) }), log, 3000);
    await expect.poll(() => stateOf(cwd, 'qa'), poll).toMatchObject({ state: 'not-started' });
    expect(existsSync(path.join(worktree(cwd, 'qa'), '.state/runs'))).toBe(false);
    // The loop reads main's runs for itself, so only the per-run reads an agent's `runs` brings count here.
    expect(requestLog(log).filter(({ url }) => /\/actions\/(?:runs|jobs)\//.test(new URL(url).pathname))).toEqual([]);
  }, 60_000);

  /** Reads the repo's real tests-speed config, so dropping `runs` from it fails here and not in a silent empty run. */
  test('The tests-speed agent asks for runs', () => {
    const config = JSON.parse(readFileSync(path.join(ROOT, 'agents/tests-speed/agent.json'), 'utf8'));
    expect(config.runs).toBeGreaterThan(0);
  });
});

/** An agent can name another workflow to read runs of (#1682, #2370). */
describe.skip('runs of the workflow an agent names', () => {
  /** With `workflow` set, tf reads that workflow's runs instead of tests.yml's, so the tests-flaky agent can read flaky.yml (#1682). */
  test("A new run of an agent that names a workflow gets that workflow's runs", async () => {
    const { log } = await proxyRequests();
    const cwd = repoWith({ 'tests-flaky': { cron: YEARLY, label: 'flaky', runs: 1, workflow: 'flaky.yml' } });
    const flaky = { ...RUN, id: 9, conclusion: 'failure', display_title: 'Flaky (10)' };
    const github = fixture({
      [`${API}/actions/workflows/flaky.yml/runs.json`]: listing([flaky]),
      [`${API}/actions/runs/9/jobs.json`]: { total_count: 0, jobs: [] },
    });
    loop(cwd, github, log, 3000);
    await expect.poll(() => stateOf(cwd, 'tests-flaky'), poll).toMatchObject({ state: 'not-started' });
    expect(readRuns(cwd, 'tests-flaky')).toMatchObject([{ id: 9, displayTitle: 'Flaky (10)' }]);
  }, 60_000);
});

/** Under trains, main gets no runs, so an agent can ask for the Train tests runs of train and the other trains instead (#2370). */
describe.skip('runs of trains', () => {
  const run = (id: number, branch: string, status: string, conclusion: string | null) => ({
    id,
    status,
    conclusion,
    created_at: `2026-12-09T0${id}:00:00Z`,
    head_sha: `sha${id}`,
    head_branch: branch,
    display_title: 'Train tests',
    html_url: `https://github.com/thekevinscott/twilightfactory/actions/runs/${id}`,
  });

  /** Newest first: a train still testing, a feeder whose jobs skip, a failed train, a passing split half and one more failed train. */
  const RUNS = [
    run(5, 'train', 'in_progress', null),
    run(4, 'issue-12', 'completed', 'skipped'),
    run(3, 'train', 'completed', 'failure'),
    run(2, 'split-40-a', 'completed', 'success'),
    run(1, 'train', 'completed', 'failure'),
  ];

  /**
   * Under trains nothing runs on main (#1924), so the tests-flaky agent found no runs and did nothing (#2087). tf lists
   * train-tests.yml's runs across branches and keeps the finished ones from train and the other trains, up to `runs`, each with
   * its branch.
   */
  test('A new run of an agent that asks for train runs gets the last finished Train tests runs of train and the other trains', async () => {
    const { log } = await proxyRequests();
    const cwd = repoWith({ 'tests-flaky': { cron: YEARLY, label: 'flaky', runs: 2, trains: true } });
    const github = fixture({
      [`${API}/actions/workflows/train-tests.yml/runs.json`]: listing(RUNS),
      [`${API}/actions/runs/3/jobs.json`]: { total_count: 0, jobs: [] },
      [`${API}/actions/runs/2/jobs.json`]: { total_count: 0, jobs: [] },
    });
    loop(cwd, github, log, 3000);
    await expect.poll(() => stateOf(cwd, 'tests-flaky'), poll).toMatchObject({ state: 'not-started' });
    const runs = readRuns(cwd, 'tests-flaky');
    expect(runs).toMatchObject([
      { id: 3, conclusion: 'failure', headSha: 'sha3', headBranch: 'train' },
      { id: 2, conclusion: 'success', headSha: 'sha2', headBranch: 'split-40-a' },
    ]);
    expect(runs).toHaveLength(2);
  }, 60_000);
});

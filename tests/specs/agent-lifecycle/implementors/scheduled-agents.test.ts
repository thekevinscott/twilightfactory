/**
 * tf's loop runs the scheduled machine for each agent in agents/<name>/ and starts its runs through the agent machine
 * (#1125, packages/state-machines/scheduled/README.md). Each spec runs `tf run` on a repo of its own with agents on
 * origin/main and a fixture folder it builds, then reads what the loop did to the worktree, its journal and GitHub
 * (#2370).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const API = 'api.github.com/repos/thekevinscott/twilightfactory';
const STATE_FILE = '.state/scheduled/agent.json';
// Fires once a year, so a spec knows the fire a new run answers.
const YEARLY = '0 0 1 1 *';
const YEAR = new Date().getUTCFullYear();
const DUE = `${YEAR}-01-01T00:00:00.000Z`;
const LAST_YEAR = `${YEAR - 1}-01-01T00:00:00.000Z`;

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const runs = (workflowRuns: unknown[] = []) => ({ total_count: workflowRuns.length, workflow_runs: workflowRuns });

const HEAD = 'abc';
const PASSED = {
  id: 6,
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-12-07T00:00:00Z',
  head_sha: HEAD,
  display_title: 'Tests (plain)',
  html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/6',
};
const FAILED = {
  ...PASSED,
  id: 7,
  conclusion: 'failure',
  created_at: '2026-12-07T01:00:00Z',
  html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/7',
};

// Each key a file under the fixture folder, each value its JSON answer. Main's head and its last tests run answer the
// loop's read of whether main is failing; without them that read fails and every agent's step fails with it.
const fixture = (answers: Record<string, unknown> = {}) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-scheduled-fixture-'));
  const all = {
    [`${API}/issues.json`]: [],
    [`${API}/pulls.json`]: [],
    [`${API}/commits/HEAD.json`]: { sha: HEAD },
    [`${API}/actions/workflows/tests.yml/runs.json`]: runs([PASSED]),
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

// What an earlier run left behind: its worktree on agent-<name> from main, and its state file.
const ranBefore = (cwd: string, name: string, state: object) => {
  const dir = worktree(cwd, name);
  git(cwd, 'worktree', 'add', '-q', '--no-track', dir, '-b', `agent-${name}`, 'origin/main');
  mkdirSync(path.dirname(path.join(dir, STATE_FILE)), { recursive: true });
  writeFileSync(path.join(dir, '.state', '.gitignore'), '*\n');
  writeFileSync(path.join(dir, STATE_FILE), JSON.stringify(state));
  return dir;
};

const loopEnv = (fixtureDir: string, log: string, every = 200, runtime = runtimeDir()) => ({
  ...process.env,
  ...proxyEnv(fixtureDir, log),
  GH_TOKEN: 'gho_scheduled',
  TF_WATCH_MS: String(every),
  TF_REFRESH_MS: String(every),
  XDG_RUNTIME_DIR: runtime,
});

// `tf run` in `cwd`, ticking every `every` ms. Returns its journal so far.
const loop = (cwd: string, fixtureDir: string, log: string, every = 200, runtime = runtimeDir()) => {
  const env = loopEnv(fixtureDir, log, every, runtime);
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return () => output;
};

const starts = (journal: string) =>
  journal
    .split('\n')
    .filter(line => line.startsWith('agent: start '))
    .map(line => JSON.parse(line.slice('agent: start '.length)));

const poll = { timeout: 30_000, interval: 50 };

/** Reads this repo's own agents/ folder, so a real agent dropping off the schedule fails here. */
test.skip('This repo schedules its qa agent', () => {
  const config = JSON.parse(readFileSync(path.join(ROOT, 'agents/qa/agent.json'), 'utf8'));
  expect(config).toMatchObject({ name: 'qa', cron: expect.any(String) });
  expect(config.disabled).toBeUndefined();
});

/**
 * Each run gets its own worktree and branch, and the state file records which cron fire it answers, so that fire isn't
 * run twice. `disabled` lets an agent stay in the repo without running: it must not reach the schedule at all.
 */
test.skip('A new agent starts a run on agent-<name> from main with the fire it answers, and a disabled agent gets none', async () => {
  const { log } = await proxyRequests();
  const cwd = repoWith({ qa: { cron: YEARLY }, off: { cron: YEARLY, disabled: true } });
  // Slow ticks, so the state file is read before the next tick starts the agent.
  loop(cwd, fixture(), log, 3000);
  await expect.poll(() => stateOf(cwd, 'qa'), poll).toEqual({ state: 'not-started', tries: 0, due: DUE });
  expect(git(worktree(cwd, 'qa'), 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('agent-qa');
  expect(git(worktree(cwd, 'qa'), 'rev-parse', 'HEAD')).toBe(git(cwd, 'rev-parse', 'origin/main'));
  expect(existsSync(worktree(cwd, 'off'))).toBe(false);
}, 60_000);

/**
 * A scheduled run uses the same agent machine as issues and PRs, so restarts and delivery work the same way. The subagent
 * is named after the agent, not an issue or PR number, so the mod can find and track it. An agent.json that names a
 * model passes it on, so the mod launches the subagent on it (#1925).
 */
test.skip('The tick after a new run asks the mod for a subagent named by its agent, on the model its agent.json names', async () => {
  const { log } = await proxyRequests();
  const cwd = repoWith({ qa: { cron: YEARLY }, review: { cron: YEARLY, model: 'claude-opus-5-5' } });
  const journal = loop(cwd, fixture(), log);
  const startOf = (name: string) => starts(journal()).find(request => request.name === name);
  await expect.poll(() => startOf('qa'), poll).toBeDefined();
  const dir = worktree(cwd, 'qa');
  expect(startOf('qa')).toEqual({ kind: 'agent', name: 'qa', dir, stateFile: path.join(dir, STATE_FILE) });
  await expect.poll(() => startOf('review'), poll).toMatchObject({ kind: 'agent', name: 'review', model: 'claude-opus-5-5' });
}, 60_000);

/** Once it has filed everything, the run rests until the cron fires again. With nothing reported, tf files nothing (#1120). */
test.skip('A finished run with nothing left to file waits for the next fire', async () => {
  const { log } = await proxyRequests();
  const cwd = repoWith({ qa: { cron: YEARLY }, witness: { cron: YEARLY } });
  const finished = { state: 'complete', tries: 1, due: DUE };
  ranBefore(cwd, 'qa', finished);
  const journal = loop(cwd, fixture(), log);
  // The witness's start is a second tick, and every tick steps qa too.
  await expect.poll(() => starts(journal()).some(({ name }) => name === 'witness'), poll).toBe(true);
  expect(stateOf(cwd, 'qa')).toEqual(finished);
  expect(starts(journal()).some(({ name }) => name === 'qa')).toBe(false);
  expect(requestLog(log).filter(({ method, url }) => method === 'POST' && /\/issues(?:\/\d+\/comments)?$/.test(url))).toEqual([]);
}, 60_000);

/** A new fire moves the worktree to the latest main, so each run sees current code and not the last run's base. */
test.skip('A fire since the last run starts a new run from the latest main', async () => {
  const { log } = await proxyRequests();
  const cwd = repoWith({ qa: { cron: YEARLY } });
  ranBefore(cwd, 'qa', { state: 'complete', tries: 1, due: LAST_YEAR });
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'later');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  loop(cwd, fixture(), log, 3000);
  await expect.poll(() => stateOf(cwd, 'qa'), poll).toEqual({ state: 'not-started', tries: 0, due: DUE });
  expect(git(worktree(cwd, 'qa'), 'rev-parse', 'HEAD')).toBe(git(cwd, 'rev-parse', 'main'));
}, 60_000);

/**
 * By default a scheduled agent doesn't run while main is failing, and its fire waits until main passes (#1625). An agent
 * can opt in with `runWhileFailing`. tf files no red issue since #1809, so main counts as failing when its last
 * completed tests run failed, with no red issue open (#1935).
 */
test.skip("A fire while main's last tests run failed waits, unless the agent runs while main is failing", async () => {
  const { log } = await proxyRequests();
  const cwd = repoWith({ waiting: { cron: YEARLY }, running: { cron: YEARLY, runWhileFailing: true } });
  const journal = loop(cwd, fixture({ [`${API}/actions/workflows/tests.yml/runs.json`]: runs([FAILED]) }), log);
  await expect.poll(() => stateOf(cwd, 'running'), poll).toMatchObject({ state: 'not-started', due: DUE });
  await expect.poll(() => starts(journal()).some(({ name }) => name === 'running'), poll).toBe(true);
  expect(existsSync(path.join(worktree(cwd, 'waiting'), STATE_FILE))).toBe(false);
}, 60_000);

/** Under trains tf runs no tests on main (#1924), so its last run is stale and main counts as passing (#1956). */
test.skip("Under trains, a fire runs even when main's last tests run failed", async () => {
  const { log } = await proxyRequests();
  const cwd = repoWith({ qa: { cron: YEARLY } });
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), 'merge = "train"\n');
  loop(cwd, fixture({ [`${API}/actions/workflows/tests.yml/runs.json`]: runs([FAILED]) }), log);
  await expect.poll(() => stateOf(cwd, 'qa'), poll).toMatchObject({ state: 'not-started', due: DUE });
}, 60_000);

/**
 * One scheduled agent whose step fails, here on a cron that doesn't parse, leaves the others to run (#1598). The bad
 * agent's error is reported and it gets no worktree; the good agent still gets its run, so one broken agent.json can't
 * stop every schedule.
 */
test.skip('A scheduled agent whose step fails leaves the other scheduled agents to run', async () => {
  const { log } = await proxyRequests();
  const cwd = repoWith({ bad: { cron: 'not a cron' }, good: { cron: '0 * * * *' } });
  const journal = loop(cwd, fixture(), log);
  await expect.poll(() => stateOf(cwd, 'good'), poll).toMatchObject({ state: 'not-started', due: expect.any(String) });
  await expect.poll(() => journal(), poll).toMatch(/^tf: scheduled agents: /m);
  const errors = new Set(
    journal()
      .split('\n')
      .filter(line => line.startsWith('tf: scheduled agents: ')),
  );
  expect(errors.size).toBe(1);
  expect(existsSync(worktree(cwd, 'bad'))).toBe(false);
}, 60_000);

/**
 * Kevin turns scheduled agents on one at a time to watch each (#2347). An agent with `"active": false` in its agent.json
 * sits out its due fires, whether it ran before or never did; once it is active again, its next due fire starts a run.
 */
test.skip('An inactive agent whose cron is due does not start, and flipping it to active starts it on the next due fire', async () => {
  const { log } = await proxyRequests();
  const cwd = repoWith({ qa: { cron: YEARLY, active: false }, never: { cron: YEARLY, active: false }, witness: { cron: YEARLY } });
  const finished = { state: 'complete', tries: 1, due: LAST_YEAR };
  ranBefore(cwd, 'qa', finished);
  const journal = loop(cwd, fixture(), log);
  // The witness's start is a second tick, and every tick steps the inactive agents too.
  await expect.poll(() => starts(journal()).some(({ name }) => name === 'witness'), poll).toBe(true);
  expect(stateOf(cwd, 'qa')).toEqual(finished);
  expect(existsSync(worktree(cwd, 'never'))).toBe(false);
  started.pop()?.kill('SIGKILL');
  writeFileSync(path.join(cwd, 'agents', 'qa', 'agent.json'), JSON.stringify({ name: 'qa', label: 'qa', cron: YEARLY, active: true }));
  loop(cwd, fixture(), log, 3000);
  await expect.poll(() => stateOf(cwd, 'qa'), poll).toEqual({ state: 'not-started', tries: 0, due: DUE });
}, 60_000);

/**
 * `tf run-agent` still runs an inactive agent once, so Kevin can watch one run without turning its cron on (#2347). An
 * agent that never ran gets its worktree and its run.
 */
test.skip('Run now starts one run of an inactive agent, even one that never ran', async () => {
  const { log } = await proxyRequests();
  const cwd = repoWith({ qa: { cron: YEARLY, active: false } });
  const fixtureDir = fixture();
  const runtime = runtimeDir();
  const journal = loop(cwd, fixtureDir, log, 200, runtime);
  const env = loopEnv(fixtureDir, log, 200, runtime);
  const runAgent = () => {
    try {
      return JSON.parse(
        execFileSync(cli[0], [...cli.slice(1), 'run-agent', 'qa', '--json'], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }),
      );
    } catch {
      // The loop's socket isn't listening yet.
    }
  };
  await expect.poll(runAgent, poll).toEqual({ queued: true, message: "qa runs on tf's next tick" });
  await expect.poll(() => stateOf(cwd, 'qa'), poll).toMatchObject({ due: DUE });
  await expect.poll(() => starts(journal()).some(({ name }) => name === 'qa'), poll).toBe(true);
}, 60_000);

/**
 * A scheduled agent writes its findings to .state/issues/, and tf files them, since agents never call GitHub (#1120). Each
 * spec runs `tf run` on a repo whose agent finished a run with reports, and reads the issues tf files on GitHub (#2370).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

const API = 'api.github.com/repos/thekevinscott/twilightfactory';
const STATE_FILE = '.state/scheduled/agent.json';
// Fires once a year, so a spec knows the fire a run answers.
const YEARLY = '0 0 1 1 *';
const YEAR = new Date().getUTCFullYear();
const DUE = `${YEAR}-01-01T00:00:00.000Z`;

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

// What an earlier run left behind: its worktree on agent-<name> from main, and its state file.
const ranBefore = (cwd: string, name: string, state: object) => {
  const dir = worktree(cwd, name);
  git(cwd, 'worktree', 'add', '-q', '--no-track', dir, '-b', `agent-${name}`, 'origin/main');
  mkdirSync(path.dirname(path.join(dir, STATE_FILE)), { recursive: true });
  writeFileSync(path.join(dir, '.state', '.gitignore'), '*\n');
  writeFileSync(path.join(dir, STATE_FILE), JSON.stringify(state));
  return dir;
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

const RUN = `the scheduled agent \`qa\`, on its run due ${DUE}`;

// qa finished this year's run with these files in .state/issues/.
const reported = (files: Record<string, string>) => {
  const cwd = repoWith({ qa: { cron: YEARLY, label: 'qa' } });
  const dir = ranBefore(cwd, 'qa', { state: 'complete', tries: 1, due: DUE });
  mkdirSync(path.join(dir, '.state/issues'), { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(path.join(dir, '.state/issues', name), text);
  }
  return { cwd, dir };
};

const openIssue = { number: 3, title: 'Help text is stale', html_url: 'https://github.com/thekevinscott/twilightfactory/issues/3', labels: [] };

const filed = (log: string) =>
  requestLog(log)
    .filter(({ method, url }) => method === 'POST' && new URL(url).pathname === '/repos/thekevinscott/twilightfactory/issues')
    .map(({ body }) => JSON.parse(body));

/**
 * Each markdown file becomes one issue: the first line is the title, the rest the body. The run link lets Kevin trace an
 * issue to the run that found it. A scheduled run has no issue or pull request to comment on, so its comment.md is never
 * posted.
 */
test.skip('It files each issue an agent reports, with its label and a link back to the run, and posts no comment', async () => {
  const { log } = await proxyRequests();
  const { cwd } = reported({
    'slow-start.md': '# Start takes ten seconds\n\n`tf` waits on the network before it draws.\n',
    'typo.md': 'A typo in the README\n\nIt says "teh".\n',
  });
  writeFileSync(path.join(worktree(cwd, 'qa'), 'comment.md'), 'Nothing to say.\n');
  loop(cwd, fixture(), log);
  await expect.poll(() => filed(log).length, poll).toBe(2);
  expect(filed(log)).toEqual([
    { title: 'Start takes ten seconds', body: `\`tf\` waits on the network before it draws.\n\nReported by ${RUN}`, labels: ['qa'] },
    { title: 'A typo in the README', body: `It says "teh".\n\nReported by ${RUN}`, labels: ['qa'] },
  ]);
  await expect.poll(() => stateOf(cwd, 'qa')?.finished, poll).toBe(true);
  expect(requestLog(log).filter(({ method, url }) => method === 'POST' && url.includes('/comments'))).toEqual([]);
}, 60_000);

/** A scheduled agent can find the same problem every run. Matching on title keeps it from filing a duplicate of an open issue. */
test.skip('It skips a reported issue whose title matches an open issue', async () => {
  const { log } = await proxyRequests();
  const { cwd } = reported({ 'stale.md': '# Help text is stale\n\nAgain.\n', 'new.md': '# Something new\n\nBody.\n' });
  loop(cwd, fixture({ [`${API}/issues.json`]: [openIssue] }), log);
  await expect.poll(() => filed(log).length, poll).toBe(1);
  expect(filed(log)).toEqual([{ title: 'Something new', body: `Body.\n\nReported by ${RUN}`, labels: ['qa'] }]);
}, 60_000);

/** Reports are deleted after filing, so a restarted step or the next tick can't file them again. */
test.skip('It removes each report once it is filed or skipped, so the next run files nothing twice', async () => {
  const { log } = await proxyRequests();
  const { cwd, dir } = reported({ 'stale.md': '# Help text is stale\n', 'new.md': '# Something new\n\nBody.\n' });
  loop(cwd, fixture({ [`${API}/issues.json`]: [openIssue] }), log);
  await expect.poll(() => stateOf(cwd, 'qa')?.finished, poll).toBe(true);
  expect(existsSync(path.join(dir, '.state/issues/stale.md'))).toBe(false);
  expect(existsSync(path.join(dir, '.state/issues/new.md'))).toBe(false);
  expect(filed(log)).toHaveLength(1);
}, 60_000);

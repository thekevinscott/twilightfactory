/**
 * An agent whose agent.json sets `merged` finds a brief of what merged into main since its last run in its worktree
 * when its run starts (#1925). Each pull request comes with its body, linked issue, size, files, flags and diff, ranked
 * so the riskiest come first. Each spec runs `tf run` on a repo whose main holds a dated history of merges, and reads
 * the brief its review agent's new run gets (#2370).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { copiedRepos } from '../../../fixture-copy.ts';

const API = 'api.github.com/repos/thekevinscott/twilightfactory';
const STATE_FILE = '.state/scheduled/agent.json';
const YEAR = new Date().getUTCFullYear();
// Fires once a year, so its first run's window is the 25 hours before 1 January.
const REVIEW = { name: 'review', cron: '0 0 1 1 *', label: 'review', merged: true };
const OLD = `${YEAR - 1}-12-01T10:00:00Z`;
const NEW = `${YEAR - 1}-12-31T01:00:00Z`;
const LAST_DUE = `${YEAR - 1}-12-31T06:00:00.000Z`;
const LATER = `${YEAR - 1}-12-31T10:00:00Z`;

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const flag = (level: number, comment: string) =>
  `target = "file"\ncommit = "abc"\nfile = "packages/a.ts"\nline = 1\ncolumn = 1\nlevel = ${level}\ncomment = "${comment}"\nsource = "issue #101"\ncreated = 2026-12-07T00:00:00Z\n`;

// main's history, with each merge dated where the brief's window needs it. origin/main is main, as a fetch would leave it.
const history = ({ later = false } = {}) => {
  const cwd = realpathSync(copiedRepos(`scheduled-merged-brief.test:${later}`, 'tf-repo-', () => buildHistory(later)));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
  return { cwd, git };
};

const buildHistory = (later: boolean) => {
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'tf-repo-template-')));
  let date = OLD;
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), text);
  };
  const branch = (name: string, from: string, files: Record<string, string>) => {
    git('checkout', '-q', '-B', name, from);
    for (const [file, text] of Object.entries(files)) {
      write(file, text);
    }
    git('add', ...Object.keys(files));
    git('commit', '-q', '-m', `Work on ${name}`);
  };
  const merge = (into: string, from: string, message: string) => {
    git('checkout', '-q', into);
    git('merge', '-q', '--no-ff', '-m', message, from);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'protocol.https.allow', 'never');
  git('remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  write('packages/a.ts', 'export const a = 1;\n');
  write('tests/specs/x.test.ts', "test('x', () => {});\n");
  write('docs/guide.md', '# Guide\n');
  write('agents/review/agent.json', JSON.stringify(REVIEW));
  write('agents/review/system.md', 'Review what merged.\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  // Merged before the window: not in the brief.
  branch('issue-5', 'main', { 'packages/old.ts': 'export const old = 1;\n' });
  merge('main', 'issue-5', 'Merge pull request #5 from owner/issue-5');
  date = NEW;
  // A train with two pull requests, merged with the subjects tf's train writes (#2604).
  branch('issue-11', 'main', {
    'packages/a.ts': 'export const a = 2;\nexport const b = 3;\n',
    'tests/specs/x.test.ts': "test('x', () => { expect(1).toBe(1); });\n",
    '.tf/review/aa11/comment.toml': flag(3, 'Low flag on eleven.'),
    '.tf/review/bb11/comment.toml': flag(1, 'High flag on eleven.'),
  });
  branch('issue-12', 'main', { 'docs/guide.md': '# Guide\n\nMore words.\n' });
  git('checkout', '-q', '-B', 'train', 'main');
  merge('train', 'issue-11', 'Train: pull request #11 from issue-11');
  merge('train', 'issue-12', 'Train: pull request #12 from issue-12');
  merge('main', 'train', 'Merge pull request #20 from owner/train');
  // Admin-merged, no train.
  branch('issue-13', 'main', { 'packages/b.ts': 'export const b = 1;\n'.repeat(5) });
  merge('main', 'issue-13', 'Merge pull request #13 from owner/issue-13');
  // A fix train that lands one pull request (#2604).
  branch('issue-15', 'main', { 'packages/d.ts': 'export const d = 1;\n' });
  git('checkout', '-q', '-B', 'train-fix-30', 'main');
  merge('train-fix-30', 'issue-15', 'Fix train: pull request #15');
  merge('main', 'train-fix-30', 'Merge pull request #31 from owner/train-fix-30');
  if (later) {
    date = LATER;
    branch('issue-14', 'main', { 'packages/c.ts': 'export const c = 1;\n' });
    git('checkout', '-q', '-B', 'train', 'main');
    merge('train', 'issue-14', 'Train: pull request #14 from issue-14');
    merge('main', 'train', 'Merge pull request #21 from owner/train');
  }
  git('checkout', '-q', 'main');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return cwd;
};

const PULLS = [
  { number: 11, title: 'Rank the brief', body: 'Ranks it.\n\nFixes #101', state: 'closed', merged_at: NEW, head: { ref: 'issue-11', sha: 'a' } },
  { number: 12, title: 'Reword the guide', body: 'Words.\n\nFixes #102', state: 'closed', merged_at: NEW, head: { ref: 'issue-12', sha: 'b' } },
  { number: 13, title: 'Add b', body: 'Adds b.', state: 'closed', merged_at: NEW, head: { ref: 'issue-13', sha: 'c' } },
  { number: 15, title: 'Add d', body: 'Adds d.', state: 'closed', merged_at: NEW, head: { ref: 'issue-15', sha: 'e' } },
  { number: 14, title: 'Add c', body: 'Adds c.', state: 'closed', merged_at: LATER, head: { ref: 'issue-14', sha: 'd' } },
];
const ISSUES = [
  { number: 101, title: 'Give the agent a brief', body: 'Issue one-oh-one body.', state: 'closed' },
  { number: 102, title: 'Fix the guide', body: 'Issue one-oh-two body.', state: 'closed' },
];

const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-scheduled-fixture-'));
  const answers = {
    [`${API}/issues.json`]: [],
    [`${API}/issues?state=closed.json`]: ISSUES,
    [`${API}/pulls.json`]: [],
    [`${API}/pulls?state=all.json`]: PULLS,
    [`${API}/commits/HEAD.json`]: { sha: 'abc' },
    [`${API}/actions/workflows/tests.yml/runs.json`]: { total_count: 0, workflow_runs: [] },
  };
  for (const [file, answer] of Object.entries(answers)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), JSON.stringify(answer));
  }
  return dir;
};

const worktree = (cwd: string) => path.join(cwd, '.worktrees', 'agent-review');

// `tf run` in `cwd`, ticking slowly enough that the brief is read before the next tick starts the agent.
const loop = async (cwd: string) => {
  const { log } = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv(fixture(), log),
    GH_TOKEN: 'gho_scheduled',
    TF_WATCH_MS: '3000',
    TF_REFRESH_MS: '3000',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  started.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: 'ignore' }));
};

const stateOf = (cwd: string) => {
  const file = path.join(worktree(cwd), STATE_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
};

// The brief of the review agent's first run, once its run has started.
const firstBrief = async () => {
  const { cwd } = history();
  await loop(cwd);
  await vi.waitFor(
    () => {
      if (stateOf(cwd)?.state !== 'not-started') {
        throw new Error('no run yet');
      }
    },
    { timeout: 30_000, interval: 50 },
  );
  return { dir: worktree(cwd), text: readFileSync(path.join(worktree(cwd), '.state/merged/brief.md'), 'utf8') };
};

/** The brief holds each pull request merged in the window, and none from before it. */
test.skip('A new run of an agent that sets merged gets a brief of each pull request merged since its last run', async () => {
  const { dir, text } = await firstBrief();
  expect(text).toContain('#11');
  expect(text).toContain('Rank the brief');
  expect(text).toContain('Ranks it.');
  expect(text).toContain('#101');
  expect(text).toContain('Give the agent a brief');
  expect(text).toContain('Issue one-oh-one body.');
  expect(text).toContain('tests/specs/x.test.ts');
  expect(text).toContain('packages/b.ts');
  expect(text).not.toContain('#5 ');
  expect(text).not.toContain('packages/old.ts');
  expect(readFileSync(path.join(dir, '.state/merged/11.diff'), 'utf8')).toContain('export const b = 3;');
  expect(existsSync(path.join(dir, '.state/merged/13.diff'))).toBe(true);
}, 60_000);

/**
 * A train's merges onto `train` end with the branch, and a fix train's start with "Fix train", so the brief reads both
 * to list each pull request a train landed by number (#2604).
 */
test.skip('The brief lists each pull request a train or a fix train landed', async () => {
  const { text } = await firstBrief();
  expect(text).toContain('## #11 Rank the brief');
  expect(text).toContain('## #12 Reword the guide');
  expect(text).toContain('## #15 Add d');
}, 60_000);

/** A pull request's flags read most important first, so the level 0 ones aren't missed. */
test.skip("The brief lists a pull request's flags highest level first", async () => {
  const { text } = await firstBrief();
  expect(text).toContain('High flag on eleven.');
  expect(text.indexOf('High flag on eleven.')).toBeLessThan(text.indexOf('Low flag on eleven.'));
}, 60_000);

/**
 * A pull request that skipped the train is marked, since no batch tested it, and docs-only changes sink to the bottom.
 */
test.skip('The brief marks a pull request that landed without a train, and ranks docs-only changes last', async () => {
  const { text } = await firstBrief();
  const section = (number: number) => text.split(/^## /m).find(part => part.startsWith(`#${number} `)) ?? '';
  expect(section(13)).toContain('without a train');
  expect(section(11)).not.toContain('without a train');
  expect(text.indexOf('## #13')).toBeLessThan(text.indexOf('## #12'));
  expect(text.indexOf('## #11')).toBeLessThan(text.indexOf('## #12'));
}, 60_000);

/** The window starts where the last run was due, so no merge falls between two runs. */
test.skip("The next run's brief starts where the last run's fire was due", async () => {
  const { cwd, git } = history({ later: true });
  const dir = worktree(cwd);
  git('worktree', 'add', '-q', '--no-track', dir, '-b', 'agent-review', 'origin/main');
  mkdirSync(path.join(dir, '.state/scheduled'), { recursive: true });
  writeFileSync(path.join(dir, '.state/.gitignore'), '*\n');
  writeFileSync(path.join(dir, STATE_FILE), JSON.stringify({ state: 'complete', tries: 1, due: LAST_DUE }));
  await loop(cwd);
  await expect.poll(() => stateOf(cwd)?.state, { timeout: 30_000, interval: 50 }).toBe('not-started');
  const text = readFileSync(path.join(dir, '.state/merged/brief.md'), 'utf8');
  expect(text).toContain('## #14');
  expect(text).not.toContain('## #11');
  expect(text).not.toContain('## #13');
}, 60_000);

/**
 * An agent whose agent.json sets `merged` finds a brief of what merged into main since its last run in its worktree
 * when its run starts (#1925). Each pull request comes with its body, linked issue, size, files, flags and diff, ranked
 * so the riskiest come first.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { scheduledAgents, scheduledStep } from '../../../../packages/twilight-factory/src/scheduled-agents.ts';
import { fakeGitHub, repo } from './fakes.ts';

const REVIEW = { name: 'review', cron: '0 4 * * *', label: 'review', merged: true as const };
const FIRST = Date.parse('2026-12-07T04:00:00Z');
const SECOND = Date.parse('2026-12-08T04:00:00Z');
const OLD = '2026-12-05T10:00:00Z';
const NEW = '2026-12-07T01:00:00Z';
const LATER = '2026-12-07T10:00:00Z';

const flag = (level: number, comment: string) =>
  `target = "file"\ncommit = "abc"\nfile = "packages/a.ts"\nline = 1\ncolumn = 1\nlevel = ${level}\ncomment = "${comment}"\nsource = "issue #101"\ncreated = 2026-12-07T00:00:00Z\n`;

const history = () => {
  const origin = mkdtempSync(path.join(tmpdir(), 'tf-origin-'));
  const cwd = mkdtempSync(path.join(tmpdir(), 'tf-checkout-'));
  let date = OLD;
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), text);
  };
  const branch = (name: string, from: string, files: Record<string, string>) => {
    git(cwd, 'checkout', '-q', '-B', name, from);
    for (const [file, text] of Object.entries(files)) {
      write(file, text);
    }
    git(cwd, 'add', ...Object.keys(files));
    git(cwd, 'commit', '-q', '-m', `Work on ${name}`);
  };
  const merge = (into: string, from: string, message: string) => {
    git(cwd, 'checkout', '-q', into);
    git(cwd, 'merge', '-q', '--no-ff', '-m', message, from);
  };
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(cwd, 'init', '-q', '-b', 'main');
  write('packages/a.ts', 'export const a = 1;\n');
  write('tests/specs/x.test.ts', "test('x', () => {});\n");
  write('docs/guide.md', '# Guide\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'init');
  git(cwd, 'remote', 'add', 'origin', origin);
  // Merged before the window: not in the brief.
  branch('issue-5', 'main', { 'packages/old.ts': 'export const old = 1;\n' });
  merge('main', 'issue-5', 'Merge pull request #5 from owner/issue-5');
  date = NEW;
  // A train with two pull requests.
  branch('issue-11', 'main', {
    'packages/a.ts': 'export const a = 2;\nexport const b = 3;\n',
    'tests/specs/x.test.ts': "test('x', () => { expect(1).toBe(1); });\n",
    '.tf/review/aa11/comment.toml': flag(3, 'Low flag on eleven.'),
    '.tf/review/bb11/comment.toml': flag(1, 'High flag on eleven.'),
  });
  branch('issue-12', 'main', { 'docs/guide.md': '# Guide\n\nMore words.\n' });
  git(cwd, 'checkout', '-q', '-B', 'train', 'main');
  merge('train', 'issue-11', 'Train: pull request #11');
  merge('train', 'issue-12', 'Train: pull request #12');
  merge('main', 'train', 'Merge pull request #20 from owner/train');
  // Admin-merged, no train.
  branch('issue-13', 'main', { 'packages/b.ts': 'export const b = 1;\n'.repeat(5) });
  merge('main', 'issue-13', 'Merge pull request #13 from owner/issue-13');
  git(cwd, 'push', '-q', 'origin', 'main');
  const later = () => {
    date = LATER;
    branch('issue-14', 'main', { 'packages/c.ts': 'export const c = 1;\n' });
    git(cwd, 'checkout', '-q', '-B', 'train', 'main');
    merge('train', 'issue-14', 'Train: pull request #14');
    merge('main', 'train', 'Merge pull request #21 from owner/train');
    git(cwd, 'push', '-q', 'origin', 'main');
  };
  return { cwd, later };
};

const PULLS = [
  { number: 11, title: 'Rank the brief', body: 'Ranks it.\n\nFixes #101', state: 'closed', merged_at: NEW, head: { ref: 'issue-11', sha: 'a' } },
  { number: 12, title: 'Reword the guide', body: 'Words.\n\nFixes #102', state: 'closed', merged_at: NEW, head: { ref: 'issue-12', sha: 'b' } },
  { number: 13, title: 'Add b', body: 'Adds b.', state: 'closed', merged_at: NEW, head: { ref: 'issue-13', sha: 'c' } },
  { number: 14, title: 'Add c', body: 'Adds c.', state: 'closed', merged_at: LATER, head: { ref: 'issue-14', sha: 'd' } },
];
const ISSUES = [
  { number: 101, title: 'Give the agent a brief', body: 'Issue one-oh-one body.', state: 'closed' },
  { number: 102, title: 'Fix the guide', body: 'Issue one-oh-two body.', state: 'closed' },
];

const setup = () => {
  const { cwd, later } = history();
  const github = fakeGitHub(({ url }) => {
    const { pathname } = new URL(url);
    if (pathname === '/repos/owner/name/pulls') {
      return PULLS;
    }
    if (pathname === '/repos/owner/name/issues') {
      return ISSUES;
    }
    return {};
  });
  const context = {
    github: github.github,
    repo,
    cwd,
    pullRequests: { branch: async () => [], refresh: () => undefined },
    launch: () => () => Promise.resolve(),
    failing: async () => false,
  };
  const dir = path.join(cwd, '.worktrees', 'agent-review');
  const brief = () => readFileSync(path.join(dir, '.state/merged/brief.md'), 'utf8');
  const stateFile = path.join(dir, '.state/scheduled/agent.json');
  const complete = () => writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), state: 'complete', tries: 1 }));
  return { dir, brief, complete, later, step: (now: number) => scheduledStep(context, REVIEW, now) };
};

/** The brief holds each pull request merged in the window, and none from before it. */
test('A new run of an agent that sets merged gets a brief of each pull request merged since its last run', async () => {
  const { dir, brief, step } = setup();
  expect(await step(FIRST)).toBe('NEW_RUN');
  const text = brief();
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
});

/** A pull request's flags read most important first, so the level 0 ones aren't missed. */
test("The brief lists a pull request's flags highest level first", async () => {
  const { brief, step } = setup();
  await step(FIRST);
  const text = brief();
  expect(text).toContain('High flag on eleven.');
  expect(text.indexOf('High flag on eleven.')).toBeLessThan(text.indexOf('Low flag on eleven.'));
});

/**
 * A pull request that skipped the train is marked, since no batch tested it, and docs-only changes sink to the bottom.
 */
test('The brief marks a pull request that landed without a train, and ranks docs-only changes last', async () => {
  const { brief, step } = setup();
  await step(FIRST);
  const text = brief();
  const section = (number: number) => text.split(/^## /m).find(part => part.startsWith(`#${number} `)) ?? '';
  expect(section(13)).toContain('without a train');
  expect(section(11)).not.toContain('without a train');
  expect(text.indexOf('## #13')).toBeLessThan(text.indexOf('## #12'));
  expect(text.indexOf('## #11')).toBeLessThan(text.indexOf('## #12'));
});

/** The window starts where the last run was due, so no merge falls between two runs. */
test("The next run's brief starts where the last run's fire was due", async () => {
  const { brief, complete, later, step } = setup();
  await step(FIRST);
  complete();
  later();
  expect(await step(SECOND)).toBe('NEW_RUN');
  const text = brief();
  expect(text).toContain('## #14');
  expect(text).not.toContain('## #11');
  expect(text).not.toContain('## #13');
});

/** Both settings come from the agent's own agent.json. */
test('It reads merged and model from agent.json', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-agents-'));
  mkdirSync(path.join(root, 'agents', 'review'), { recursive: true });
  const config = { ...REVIEW, model: 'claude-opus-5-5' };
  writeFileSync(path.join(root, 'agents', 'review', 'agent.json'), JSON.stringify(config));
  expect(await scheduledAgents(root)).toEqual([config]);
});

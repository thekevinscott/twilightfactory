import { execFile, execFileSync } from 'node:child_process';
import { utimesSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// Each Claude Code session's mod calls `tf fixer --json` and starts a fixer on the prompt it prints (#648).
const fixer = async (repo: string) => {
  const env = { ...process.env, ...proxyEnv('red-fixer/red'), GH_TOKEN: 'gho_one_fixer' };
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'fixer', '--json'], { cwd: repo, env, encoding: 'utf8' });
  return JSON.parse(stdout);
};

test('Two sessions asking at once for run 7 get one fixer prompt between them', async () => {
  const repo = gitRepo();
  const steps = await Promise.all([fixer(repo), fixer(repo)]);
  expect(steps.filter(step => step.prompt)).toHaveLength(1);
  expect(steps.map(step => step.phase)).toEqual(['fixing', 'fixing']);
}, 30_000);

test("A session that didn't start the fixer gets no prompt while the fixer's worktree is fresh", async () => {
  const repo = gitRepo();
  expect((await fixer(repo)).prompt).toEqual(expect.any(String));
  const second = await fixer(repo);
  expect(second.phase).toBe('fixing');
  expect(second.prompt).toBeUndefined();
}, 30_000);

// A fixer that died before filing still gets replaced, once its worktree has gone quiet (#429).
test("A fixer's worktree that changed nothing for TF_HUNG_MS gets a new fixer prompt", async () => {
  const repo = gitRepo();
  await fixer(repo);
  const worktree = path.join(repo, '.worktrees', 'red-7');
  const old = new Date('2020-01-01T00:00:00Z');
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', 'commit', '-q', '--allow-empty', '-m', 'old'], {
    cwd: worktree,
    env: { ...process.env, GIT_COMMITTER_DATE: old.toISOString(), GIT_AUTHOR_DATE: old.toISOString() },
  });
  utimesSync(path.join(repo, '.git', 'worktrees', 'red-7', 'index'), old, old);
  expect((await fixer(repo)).prompt).toEqual(expect.any(String));
}, 30_000);

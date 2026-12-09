/** Reading the GitHub owner and name from the checkout's `origin` remote (#1543). */
import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { githubRepo } from '../../../packages/twilight-factory/src/github-repo.ts';

const run = promisify(execFile);

const checkout = async (origin: string) => {
  const dir = await mkdtemp(join(tmpdir(), 'tf-github-repo-'));
  await run('git', ['init', '-q'], { cwd: dir });
  await run('git', ['remote', 'add', 'origin', origin], { cwd: dir });
  return dir;
};

/** SSH remotes are the common case on this box, and tf must parse them as well as HTTPS ones. */
test('It finds the repository from an SSH origin', async () => {
  const dir = await checkout('git@github.com:owner/name.git');
  expect(await githubRepo(dir)).toBe('owner/name');
});

/** A non-GitHub origin fails with a clear message rather than tf calling GitHub for the wrong repo. */
test('It says so when origin is not GitHub', async () => {
  const dir = await checkout('git@gitlab.com:owner/name.git');
  await expect(githubRepo(dir)).rejects.toThrow('origin is not a GitHub repository');
});

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { loadConfig } from '../../../../packages/twilight-factory/src/config.ts';
import { buildTrain, landTrain, trainPulls } from '../../../../packages/twilight-factory/src/train.ts';

// #1739: merge = "train" builds train/<n> from main and the open pull requests, oldest first, and lands a green one by fast-forward.

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

// An origin with main and pull/<n>/head refs, as GitHub keeps them, and tf's checkout of it.
const repos = (pulls: Record<number, { file: string; text: string }>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt', 'base\n');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  for (const [number, { file, text }] of Object.entries(pulls)) {
    git(author, 'checkout', '-q', '-B', `pr-${number}`, 'origin/main');
    commit(author, file, text);
    git(author, 'push', '-q', 'origin', `HEAD:refs/pull/${number}/head`);
  }
  git(dir, 'clone', '-q', origin, checkout);
  git(checkout, 'config', 'user.name', 'tf');
  git(checkout, 'config', 'user.email', 'tf@example.com');
  git(checkout, 'config', 'commit.gpgsign', 'false');
  return { origin, author, checkout };
};

const configRepo = (config: string) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-train-config-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, '.twilightfactory.toml'), config);
  return repo;
};

test('merge = "train" is a setting tf knows', async () => {
  const config = await loadConfig(configRepo('merge = "train"\n'));
  expect(config.merge).toBe('train');
  expect(config.warning).toBeUndefined();
});

test('Without merge, tf merges as before', async () => {
  expect((await loadConfig(configRepo(''))).merge).toBeUndefined();
});

test('A merge value tf does not know is an error', async () => {
  await expect(loadConfig(configRepo('merge = "squash"\n'))).rejects.toThrow(/merge/);
});

test('A train holds the pull requests in the order they were opened, on top of main', async () => {
  const { origin, checkout } = repos({ 5: { file: 'a.txt', text: 'a\n' }, 7: { file: 'b.txt', text: 'b\n' } });
  expect(await buildTrain(checkout, 1, [7, 5])).toEqual([5, 7]);
  expect(git(origin, 'merge-base', '--is-ancestor', 'main', 'train/1')).toBe('');
  expect(await trainPulls(checkout, 1)).toEqual([5, 7]);
});

test('A pull request that conflicts with the train is left out of it', async () => {
  const { checkout } = repos({ 5: { file: 'a.txt', text: 'a\n' }, 6: { file: 'a.txt', text: 'other\n' }, 7: { file: 'b.txt', text: 'b\n' } });
  expect(await buildTrain(checkout, 2, [5, 6, 7])).toEqual([5, 7]);
  expect(await trainPulls(checkout, 2)).toEqual([5, 7]);
});

test('A green train lands on main by fast-forward', async () => {
  const { origin, checkout } = repos({ 5: { file: 'a.txt', text: 'a\n' } });
  await buildTrain(checkout, 1, [5]);
  expect(await landTrain(checkout, 1)).toBe(true);
  expect(git(origin, 'rev-parse', 'main')).toBe(git(origin, 'rev-parse', 'train/1'));
});

test('A train does not land once main has moved past its base', async () => {
  const { origin, author, checkout } = repos({ 5: { file: 'a.txt', text: 'a\n' } });
  await buildTrain(checkout, 1, [5]);
  git(author, 'checkout', '-q', '-B', 'later', 'origin/main');
  const moved = commit(author, 'later.txt', 'later\n');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  expect(await landTrain(checkout, 1)).toBe(false);
  expect(git(origin, 'rev-parse', 'main')).toBe(moved);
});

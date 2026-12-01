import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// The river is a band of water and bits; a merge's number drifts through it. Match the band, never one frame of it.
const river = /🟢\s+(?<band>[▁▂▃#\d]{12})/;

const statusLine = (term) => term.getViewableBuffer()[0].join('');
const band = (term) => river.exec(statusLine(term))?.groups?.band;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const repo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-river-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  return dir;
};

test('Flowing shows a river of bits in place of the word', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/green-recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, river);
  expect(statusLine(term)).not.toMatch(/flowing/);
});

test('The river moves', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/green-recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, river);
  const first = band(term);
  await expect.poll(() => band(term), { timeout: 5000 }).not.toBe(first);
});

test('A run in progress shows the river with the run as a detail', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, /🟢\s+[▁▂▃#\d]{12} · tests running \(plain\)/);
});

// #85 merges after tf starts.
test('A merge sends its number down the river', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/notice',
    cwd: repo(),
    env: { GH_TOKEN: 'gho_pane', TF_POLL_MS: '50' },
    cols: 120,
  });
  await expect.poll(() => band(term), { timeout: 15_000 }).toMatch(/#85/);
});

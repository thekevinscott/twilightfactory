import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// A halftone band: dots of three sizes travel left to right; a merge's number travels with them. Match the band, never one frame of it.
const halftone = /🟢\s+[·•●#\d]{12}/;
// Anchored on the detail, so the band is cut out exactly.
const running = /(?<band>[·•●#\d]{12}) · tests running \(plain\)/;

const statusLine = (term) => term.getViewableBuffer()[0].join('');
const band = (term) => running.exec(statusLine(term))?.groups?.band;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const repo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-halftone-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  return dir;
};

test('Flowing shows a band of halftone dots in place of the word', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/green-recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, halftone);
  expect(statusLine(term)).not.toMatch(/flowing|[▁▂▃]/);
});

test('The band mixes dot sizes, like halftone', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, running);
  expect(new Set(band(term)).size).toBeGreaterThan(1);
});

test('The dots travel left to right', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, running);
  const first = band(term) ?? '';
  let next = first;
  await expect.poll(() => {
    next = band(term) ?? '';
    return next;
  }, { timeout: 5000 }).not.toBe(first);
  expect(next.slice(1)).toBe(first.slice(0, -1));
});

test('A run in progress shows the band with the run as a detail', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, /🟢\s+[·•●#\d]{12} · tests running \(plain\)/);
});

// #85 merges after tf starts.
test('A merge sends its number through the band', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/notice',
    cwd: repo(),
    env: { GH_TOKEN: 'gho_pane', TF_POLL_MS: '50' },
    cols: 120,
  });
  await expect.poll(() => statusLine(term), { timeout: 15_000 }).toMatch(/🟢\s+[·•●#\d]*#85/);
});

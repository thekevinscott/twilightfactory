import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

// #1004: a settings button at the status row's right end opens a view of the checkout's .twilightfactory/state.json.

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its element in reverse video.
const ringed = (term: Term) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col)).filter(cell => cell.reverse).map(cell => cell.data).join(''),
  );

const ringHolds = (term: Term, pattern: RegExp) => () => ringed(term)().some(text => pattern.test(text));

const until = (check: () => boolean) =>
  vi.waitFor(() => {
    if (!check()) { throw new Error('not yet'); }
  }, { timeout: 15_000 });

const settle = () =>
  new Promise(resolve => {
    setTimeout(resolve, 300);
  });

const withSettings = (settings?: Record<string, unknown>) => {
  const cwd = gitRepo();
  if (settings) {
    mkdirSync(path.join(cwd, '.twilightfactory'));
    writeFileSync(path.join(cwd, '.twilightfactory/state.json'), JSON.stringify(settings));
  }
  return cwd;
};

// Up from the first issue to the status, then right past review and release to the settings button.
const openSettings = async (term: Term) => {
  await expectTerminal(term.getByText(/review [▱▰]+/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await until(ringHolds(term, /#91 /));
  term.write('\x1b[A');
  await until(ringHolds(term, /tests running \(plain\)$/));
  for (let step = 0; step < 4 && !ringHolds(term, /^⚙$/)(); step += 1) {
    term.write('\x1b[C');
    await settle();
  }
  await until(ringHolds(term, /^⚙$/));
  term.write('\r');
  await expectTerminal(term.getByText('Esc back')).toBeVisible({ timeout: 15_000 });
};

const start = (terminal: Parameters<typeof startClaude>[0], cwd: string, log: string) =>
  startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-row-robot-long', log), GH_TOKEN: 'gho_mod' }, cols: COLS, cwd });

test('The status row ends in a settings button, right of release', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = start(terminal, withSettings(), log);
  await expectTerminal(term.getByText(/tests running \(plain\) +review .* +release +⚙/)).toBeVisible({ timeout: 15_000 });
}, 60_000);

test('Enter on the settings button opens a view of each setting with its value, and Esc goes back', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = start(terminal, withSettings({ theme: 'light' }), log);
  await openSettings(term);
  await expectTerminal(term.getByText('theme')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('light')).toBeVisible();
  term.write('\x1b');
  await expectTerminal(term.getByText('Esc back')).notToBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/review [▱▰]+/)).toBeVisible();
}, 60_000);

test('With no settings yet, the settings view says so', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = start(terminal, withSettings(), log);
  await openSettings(term);
  await expectTerminal(term.getByText('No settings yet.')).toBeVisible({ timeout: 15_000 });
}, 60_000);

test('A value edited in the settings view is written to state.json', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = withSettings({ theme: 'light' });
  const term = start(terminal, cwd, log);
  await openSettings(term);
  await expectTerminal(term.getByText('light')).toBeVisible({ timeout: 15_000 });
  term.write('\x7f'.repeat('light'.length));
  await settle();
  term.write('dark');
  await settle();
  term.write('\r');
  await expect.poll(() => JSON.parse(readFileSync(path.join(cwd, '.twilightfactory/state.json'), 'utf8')), { timeout: 15_000 }).toEqual({ theme: 'dark' });
}, 60_000);

/**
 * A settings button at the status row's right end opens a popover of the checkout's .twilightfactory/state.json, over
 * the list as the status menu's is (#1004, #950). Kevin changes tf's settings there without editing the file.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeSession, clickable, startClaude } from '../../claude-code.ts';
import { pressUntil } from '../../press-until.ts';

const COLS = 160;

const LEFT = '\x1b[D';
const RIGHT = '\x1b[C';
const DOWN = '\x1b[B';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its element in reverse video.
const ringed = (term: Term) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  );

const ringHolds = (term: Term, pattern: RegExp) => () => ringed(term)().some(text => pattern.test(text));

const until = (check: () => boolean) =>
  vi.waitFor(
    () => {
      if (!check()) {
        throw new Error('not yet');
      }
    },
    { timeout: 15_000 },
  );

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
  await expectTerminal(term.getByText(/review +release/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await until(ringHolds(term, /#91 /));
  term.write('\x1b[A');
  await until(ringHolds(term, /tests running \(plain\)$/));
  await pressUntil(term, '\x1b[C', ringHolds(term, /^⚙$/), { timeout: 15_000 });
  term.write('\r');
  await expectTerminal(term.getByText('Esc close')).toBeVisible({ timeout: 15_000 });
};

const rowOf = (term: Term, text: string) => term.getByText(text).cells[0]?.row;

const start = (terminal: Parameters<typeof startClaude>[0], cwd: string, log: string) =>
  startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-row-robot-long', log), GH_TOKEN: 'gho_mod' }, cols: COLS, cwd });

// A session per settings file the tests start from, shared by the tests that start from it (#2933).
const sessionWith = (settings?: Record<string, unknown>) =>
  claudeSession(async terminal => {
    const { log } = await proxyRequests();
    const cwd = withSettings(settings);
    const term = start(terminal, cwd, log);
    await expectTerminal(term.getByText(/review +release/)).toBeVisible({ timeout: 15_000 });
    return { term, cwd };
  });
const unset = sessionWith();

// From ⚙ with the popover closed: Down rings the first issue, and Escape there gives the prompt the keys back.
const backToPrompt = async (term: Term) => {
  await until(ringHolds(term, /^⚙$/));
  await pressUntil(term, DOWN, ringHolds(term, /#91 /), { timeout: 15_000 });
  term.write('\x1b');
  await until(() => !ringHolds(term, /#91 /)());
};

const closeSettings = async (term: Term) => {
  term.write('\x1b');
  await expectTerminal(term.getByText('Esc close')).notToBeVisible({ timeout: 15_000 });
  await backToPrompt(term);
};

/** The scheduled agents' robot button arrived later and sits between release and ⚙ (#1239), so ⚙ stays last. */
test.skip('The status row ends in a settings button, right of release and the robot button (#1239)', async () => {
  const { term } = unset();
  await expectTerminal(term.getByText(/tests running \(plain\) +review +release +🤖 +⚙/)).toBeVisible({ timeout: 15_000 });
}, 60_000);

/** The popover draws over the list, so #90 stays on its row, and Esc hands the ring back to ⚙. */
test.skip('Enter on the settings button opens a popover of each setting over the list, and Esc in it closes it and rings ⚙', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = start(terminal, withSettings({ theme: 'light' }), log);
  await expectTerminal(term.getByText('#90 Open since last week')).toBeVisible({ timeout: 15_000 });
  const before = rowOf(term, '#90 Open since last week');
  await openSettings(term);
  await expectTerminal(term.getByText('theme')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('light')).toBeVisible();
  expect(rowOf(term, '#90 Open since last week')).toBe(before);
  await until(ringHolds(term, /theme|light/));
  term.write('\x1b');
  await expectTerminal(term.getByText('Esc close')).notToBeVisible({ timeout: 15_000 });
  await until(ringHolds(term, /^⚙$/));
}, 60_000);

/** auto-pickup is listed before it is ever set, as a toggle Enter flips (#1084). Flipping it writes the file the loop reads. */
test.skip('With no settings yet, the settings popover shows auto-pickup off, and Enter on it turns it on in state.json', async () => {
  const { term, cwd } = unset();
  await openSettings(term);
  await expectTerminal(term.getByText(/auto-pickup +◯━ off/)).toBeVisible({ timeout: 15_000 });
  await until(ringHolds(term, /off$/));
  term.write('\r');
  await expect
    .poll(() => JSON.parse(readFileSync(path.join(cwd, '.twilightfactory/state.json'), 'utf8')), { timeout: 15_000 })
    .toEqual({ 'auto-pickup': true });
  await expectTerminal(term.getByText(/auto-pickup +━● on/)).toBeVisible({ timeout: 15_000 });
  await until(ringHolds(term, /on$/));
  await clickable(Date.now());
  term.write('\r');
  await expectTerminal(term.getByText(/auto-pickup +◯━ off/)).toBeVisible({ timeout: 15_000 });
  await closeSettings(term);
}, 60_000);

// #1452: what the popover draws between its borders on the row with the given text.
const popoverRow = (term: Term, row: number, text: string) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  new RegExp(`│(?<inner>[^│]*${text}[^│]*)│`, 'u').exec(Array.from({ length: COLS }, (_, col) => term._getCharAt(row, col).data || ' ').join(''))?.groups
    ?.inner;

/**
 * The toggle row fills the popover, so the long issue title beneath does not show through, and its value is a toggle at
 * the right edge (#1452).
 */
test.skip('The settings popover draws auto-pickup as a toggle at the right edge, over the row beneath', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = start(terminal, withSettings({ 'auto-pickup': true }), log);
  await openSettings(term);
  await expectTerminal(term.getByText('auto-pickup')).toBeVisible({ timeout: 15_000 });
  const row = rowOf(term, 'auto-pickup');
  await vi.waitFor(() => expect(popoverRow(term, row ?? -1, 'auto-pickup')).toMatch(/^auto-pickup +━● on$/), { timeout: 15_000 });
}, 60_000);

/** Left and right move the input's cursor: "drak" is fixed to "dark" in place. Enter saves the edited value. */
test.skip('A value edited in the settings popover is written to state.json', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = withSettings({ theme: 'light' });
  const term = start(terminal, cwd, log);
  await openSettings(term);
  await expectTerminal(term.getByText('light')).toBeVisible({ timeout: 15_000 });
  // Each edit waits for the field to draw it: the value, or its cursor, one reversed cell.
  term.write('\x7f'.repeat('light'.length));
  await expectTerminal(term.getByText('light')).notToBeVisible({ timeout: 15_000 });
  term.write('drak');
  await expectTerminal(term.getByText('drak')).toBeVisible({ timeout: 15_000 });
  term.write(LEFT);
  await until(ringHolds(term, /k$/));
  term.write(LEFT);
  await until(ringHolds(term, /a$/));
  term.write('\x7f');
  await expectTerminal(term.getByText('dak')).toBeVisible({ timeout: 15_000 });
  term.write(RIGHT);
  await until(ringHolds(term, /k$/));
  term.write('r');
  await expectTerminal(term.getByText('dark')).toBeVisible({ timeout: 15_000 });
  term.write('\r');
  await expect.poll(() => JSON.parse(readFileSync(path.join(cwd, '.twilightfactory/state.json'), 'utf8')), { timeout: 15_000 }).toEqual({ theme: 'dark' });
}, 60_000);

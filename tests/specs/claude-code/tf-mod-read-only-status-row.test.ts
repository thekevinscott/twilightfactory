/**
 * The status row's release button and menu; a session that isn't the active one says so and writes nothing (#625).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { isGithubWrite, startReadOnly } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The fixed label for a refused write, not tf's own words (#835).
const REFUSED = 'read-only: another session is active';

type Term = Awaited<ReturnType<typeof startReadOnly>>['term'];

// The focus ring draws its element in reverse video. Read by cell, since the emoji ahead of it on the row is two cells wide.
const ringed = (term: Term) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: 160 }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  );

const settle = () =>
  new Promise(resolve => {
    setTimeout(resolve, 300);
  });

const until = (check: () => boolean) =>
  vi.waitFor(() => {
    if (!check()) {
      throw new Error('not yet');
    }
  });

// Presses the key until the check holds, over the status row's other buttons on the way.
const walk = async (term: Term, key: string, check: () => boolean) => {
  for (let step = 0; step < 4 && !check(); step += 1) {
    term.write(key);
    await settle();
  }
  await until(check);
};

const ringHolds = (term: Term, pattern: RegExp) => () => ringed(term)().some(text => pattern.test(text));

/**
 * Goes all the way through the release dialog and confirms, so the refusal comes from the session, not from a dialog that
 * never opened. No GitHub write follows.
 */
test('A read-only session cuts no release when Kevin confirms one', async ({ terminal }) => {
  const { term, log } = await startReadOnly(terminal, { mod, fixture: 'pr-pane/release-due' });
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await until(ringHolds(term, /tests running \(plain\)/));
  await walk(term, '\x1b[C', ringHolds(term, /^release due$/));
  term.write('\r');
  await expectTerminal(term.getByText(/Release ccccccc as v\d{4}\.\d{2}\.\d{2}-ccccccc\?/)).toBeVisible();
  // The dialog takes no keys for a moment after it shows: Down until the ring leaves Release, then back up to it.
  await expect
    .poll(
      () => {
        // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the whole screen.
        const moved = term._getScreenText().includes('❯ 2. Cancel');
        if (!moved) {
          term.write('\x1b[B');
        }
        return moved;
      },
      { interval: 200 },
    )
    .toBe(true);
  // An Enter after a quick Down and Up is dropped: let the Down land first.
  await settle();
  term.write('\x1b[A');
  await expectTerminal(term.getByText('❯ 1. Release')).toBeVisible();
  term.write('\r');
  await expectTerminal(term.getByText(`tf: no release: ${REFUSED}`)).toBeVisible({ timeout: 15_000 });
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

// ctrl+x tab rings the first issue; Up rings the status, and Enter on that opens its menu.
const pickInMenu = async (term: Term, items: RegExp[]) => {
  term.write('\x18');
  term.write('\t');
  await until(ringHolds(term, /#91 /));
  await walk(term, '\x1b[A', ringHolds(term, /tests running \(plain\)/));
  term.write('\r');
  await expectTerminal(term.getByText('plain run')).toBeVisible();
  for (const item of items) {
    await walk(term, '\x1b[B', ringHolds(term, item));
  }
  term.write('\r');
};

/** Picking plain run from the status menu shows the fixed read-only label and dispatches nothing on GitHub. */
test('A read-only session dispatches no tests run from the status menu', async ({ terminal }) => {
  const { term, log } = await startReadOnly(terminal, { mod, fixture: 'pr-pane/status-menu' });
  await pickInMenu(term, [/plain run/]);
  await expectTerminal(term.getByText(`tf: couldn't start a plain run: ${REFUSED}`)).toBeVisible({ timeout: 15_000 });
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

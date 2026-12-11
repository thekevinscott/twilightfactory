/**
 * The status row's menu, which starts a tests run on main from the pane (#588).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeSession, startClaude } from '../../claude-code.ts';
import { pressUntil } from '../../press-until.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

// The status line under the prompt repeats the status, so only the pane's row, the first, counts.
const ringsStatus = (term: ReturnType<typeof startClaude>) => () => {
  const [first, ...rest] = term.getByText('tests running (plain)').cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return first !== undefined && [first, ...rest].filter(({ row }) => row === first.row).every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// What the ring holds on screen, row by row. Read by cell, since ⚙ is two cells wide.
const ringRows = (term: ReturnType<typeof startClaude>) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the screen's size.
  Array.from({ length: term._rows }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: term._cols }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join('')
      .trim(),
  ).filter(Boolean);

// Only the status row's button `text` is ringed.
const ringsOnly = (term: ReturnType<typeof startClaude>, text: string) => () => ringRows(term).includes(text);

// Only the settings button at the status row's right end is ringed.
const ringsSettings = (term: ReturnType<typeof startClaude>) => ringsOnly(term, '⚙');

const until = (check: () => boolean, timeout?: number) =>
  vi.waitFor(
    () => {
      if (!check()) {
        throw new Error('not yet');
      }
    },
    { timeout },
  );

const settle = () =>
  new Promise(resolve => {
    setTimeout(resolve, 300);
  });

// ctrl+x tab rings the first issue; one Up rings the status, and Enter on that opens its menu. On a loaded runner Claude
// Code's own move for the Up can ring ⚙ instead, where Up stays put; Left walks back to the status (#3349, #3369).
const openMenu = async (term: ReturnType<typeof startClaude>) => {
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await until(holdsFocus(term, '#91 Open and in review'));
  term.write('\x1b[A');
  await until(() => ringsStatus(term)() || ringsSettings(term)(), 15_000);
  await pressUntil(term, '\x1b[D', ringsStatus(term), { timeout: 15_000 });
  term.write('\r');
  await expectTerminal(term.getByText('trigger plain run')).toBeVisible();
};

// The menu sits under the status row and its buttons.
const pickInMenu = async (term: ReturnType<typeof startClaude>, items: string[]) => {
  for (const item of items) {
    await pressUntil(term, '\x1b[B', holdsFocus(term, item));
  }
  term.write('\r');
};

// The dispatch test starts its own session: its chat line says "plain run", which the Esc test checks is gone.
const session = claudeSession(async terminal => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  return { term, log };
});

// From the status with the menu closed: Down rings the first issue, and Escape there gives the prompt the keys back.
const backToPrompt = async (term: ReturnType<typeof startClaude>) => {
  await until(ringsStatus(term), 15_000);
  await pressUntil(term, '\x1b[B', holdsFocus(term, '#91 Open and in review'), { timeout: 15_000 });
  term.write('\x1b');
  await until(() => !holdsFocus(term, '#91 Open and in review')(), 15_000);
};

/** Picking trigger plain run posts a `tests.yml` dispatch on main with kind plain, and the chat confirms it. */
test('The status row opens a menu, and picking a run dispatches tests.yml on main', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await openMenu(term);
  await pickInMenu(term, ['trigger plain run']);
  const dispatch = await next(isDispatch);
  expect(JSON.parse(dispatch.body)).toEqual({ ref: 'main', inputs: { kind: 'plain' } });
  await expectTerminal(term.getByText('tf: started a plain run on main')).toBeVisible({ timeout: 15_000 });
});

/** The measured run kind was dropped, so the menu must not offer it (#957). */
test('The status row menu offers no measured run', async () => {
  const { term } = session();
  await openMenu(term);
  await settle();
  await expectTerminal(term.getByText('measured run')).notToBeVisible();
  term.write('\x1b');
  await expectTerminal(term.getByText('plain run')).notToBeVisible();
  await backToPrompt(term);
});

/** Esc is a safe way out: nothing is dispatched, and the ring goes back to the status where it started (#952). */
test('Esc closes the status row menu without a dispatch, and the ring goes back to the status', async () => {
  const { term, log } = session();
  const seen = requestLog(log).length;
  await openMenu(term);
  term.write('\x1b');
  await expectTerminal(term.getByText('plain run')).notToBeVisible();
  await until(ringsStatus(term));
  await settle();
  expect(requestLog(log).slice(seen).filter(isDispatch)).toEqual([]);
  await backToPrompt(term);
});

/**
 * Enter typed right behind the Up that rings the status opens its menu (#2782). Two writes, not one: Claude Code reads
 * Up and Enter sent in one write as neither key. This passes without #2782's change too: the flake it chased was the
 * gear taking the Enter on a loaded runner, which the next test pins (#2850).
 */
test('Enter right after the Up that rings the status opens its menu', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await until(holdsFocus(term, '#91 Open and in review'));
  term.write('\x1b[A');
  term.write('\r');
  await expectTerminal(term.getByText('trigger plain run')).toBeVisible();
});

const SETTINGS = 'auto-pickup';

// Up then Enter 1 ms behind it, until either opened the menu or the settings. Claude Code reads keys that reach it in one
// read as neither key, so a pair that left the ring on #91 is typed again. A pair that moved it is not: on a loaded
// runner the menu can take seconds to draw, and a second Enter would close it again (#3280).
const upThenEnter = async (term: ReturnType<typeof startClaude>) => {
  const opened = () => term.getByText('trigger plain run').cells.length > 0 || term.getByText(SETTINGS).cells.length > 0;
  const read = () => opened() || !holdsFocus(term, '#91 Open and in review')();
  for (let tries = 0; tries < 4 && !read(); tries += 1) {
    term.write('\x1b[A');
    term.write('\r', 1);
    await vi
      .waitFor(
        () => {
          if (!read()) {
            throw new Error('not yet');
          }
        },
        { timeout: 10_000 },
      )
      .catch(() => undefined);
  }
};

/**
 * Enter typed a few ms behind the Up that rings the status opens its menu on a loaded runner. Keys that reach Claude
 * Code at once raise no hook in the mod, so Claude Code moved the ring itself, from #91 back onto ⚙ at the end of the
 * status row, and the Enter opened the settings instead (#2782, #2855).
 */
test('Enter right after the Up that rings the status opens its menu on a loaded runner', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, {
    mod,
    env: { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod' },
    cols: 160,
    cwd: gitRepo(),
    loaded: true,
  });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 30_000 });
  term.write('\x18');
  term.write('\t');
  await until(holdsFocus(term, '#91 Open and in review'));
  await upThenEnter(term);
  await expectTerminal(term.getByText('trigger plain run')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(SETTINGS)).notToBeVisible();
}, 120_000);

/**
 * Up from the first issue rings the status on a loaded runner, never the settings button at the status row's end.
 * There the mod's Up can answer after Claude Code has passed the key on and rung ⚙ itself, and the mod then took that
 * ring for the person's own move (#3349, #3428).
 */
test('Up from the first issue rings the status, not the settings button, on a loaded runner', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, {
    mod,
    env: { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod' },
    cols: 160,
    cwd: gitRepo(),
    loaded: true,
  });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 30_000 });
  for (let round = 0; round < 5; round += 1) {
    term.write('\x18');
    term.write('\t');
    await until(holdsFocus(term, '#91 Open and in review'), 15_000);
    term.write('\x1b[A');
    await until(() => !holdsFocus(term, '#91 Open and in review')(), 15_000);
    await settle();
    expect(ringsSettings(term)()).toBe(false);
    expect(ringsStatus(term)()).toBe(true);
    term.write('\x1b[B');
    await until(holdsFocus(term, '#91 Open and in review'), 15_000);
    term.write('\x1b');
    await until(() => !holdsFocus(term, '#91 Open and in review')(), 15_000);
  }
}, 180_000);

// Waits for `check` after a key, and on a timeout names the key and shows what the ring holds and the screen.
const reach = (term: ReturnType<typeof startClaude>, after: string, check: () => boolean) =>
  until(check, 15_000).catch(() => {
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the screen.
    throw new Error(`not reached after ${after}; ringed: ${ringRows(term).join(' | ') || 'nothing'}\n${term._getScreenText()}`);
  });

/**
 * Escape and the arrows reach the mod on a loaded runner. Their hooks read the mod's state before they answered, and
 * past Claude Code's 50 ms the key went on: Escape on the menu handed the keys back to the prompt, and Left moved the
 * session to the background. The spec typed Up again when a press seemed lost, which hid it: Kevin loses that press too
 * (#3349, #3369).
 */
test('Escape and Left reach the status row menu on a loaded runner', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, {
    mod,
    env: { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod' },
    cols: 160,
    cwd: gitRepo(),
    loaded: true,
  });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 30_000 });
  term.write('\x18');
  term.write('\t');
  await reach(term, 'ctrl+x tab', holdsFocus(term, '#91 Open and in review'));
  for (let round = 0; round < 3; round += 1) {
    term.write('\x1b[A');
    await reach(term, `Up in round ${round}`, ringsStatus(term));
    term.write('\r');
    await expectTerminal(term.getByText('trigger plain run')).toBeVisible({ timeout: 15_000 });
    term.write('\x1b');
    await expectTerminal(term.getByText('trigger plain run')).notToBeVisible({ timeout: 15_000 });
    await reach(term, `Escape in round ${round}`, ringsStatus(term));
    term.write('\x1b[C');
    await reach(term, `Right in round ${round}`, ringsOnly(term, 'review'));
    term.write('\x1b[D');
    await reach(term, `Left in round ${round}`, ringsStatus(term));
    term.write('\x1b[B');
    await reach(term, `Down in round ${round}`, holdsFocus(term, '#91 Open and in review'));
  }
}, 240_000);

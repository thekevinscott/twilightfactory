/**
 * The mod pane's keys change the pane in under 0.1 s, from the key press to the change on screen (#3660). Kevin: "Most
 * functions in tf, including those that depend on external endpoints, should resolve in under .1s." Opening an issue
 * reads it from tf's loop, which answers from its local store, so GitHub's latency should not sit on the path either.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../claude-code.ts';

const BUDGET_MS = 100;

const ROUNDS = 5;

const WAIT_MS = 15_000;

const mod = fileURLToPath(new URL('../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// What the ring holds on screen, row by row. Read by cell, since ⚙ is two cells wide.
const ringRows = (term: Term) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the screen's size.
  Array.from({ length: term._rows }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: term._cols }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join('')
      .trim(),
  ).filter(Boolean);

// The status line under the prompt repeats the status, so only the pane's row, the first, counts.
const ringsStatus = (term: Term) => () => ringRows(term).some(row => row.includes('tests running (plain)'));

const ringsOnly = (term: Term, text: string) => () => ringRows(term).includes(text);

const shows = (term: Term, text: string) => () => term.getByText(text).cells.length > 0;

const hides = (term: Term, text: string) => () => term.getByText(text).cells.length === 0;

// A Claude Code session with tf's mod, its pane focused on #91, and a key press timed from the write to the first
// screen that shows its change.
const focused = async (terminal: Parameters<typeof startClaude>[0], times: Record<string, number[]>) => {
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/status-menu'), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 30_000 });
  const press = async (name: string, key: string, changed: () => boolean) => {
    const started = performance.now();
    term.write(key);
    while (!changed()) {
      if (performance.now() - started > WAIT_MS) {
        // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the screen.
        throw new Error(`no change after ${name}; ringed: ${ringRows(term).join(' | ') || 'nothing'}\n${term._getScreenText()}`);
      }
      await sleep(1);
    }
    times[name] = [...(times[name] ?? []), Math.round(performance.now() - started)];
  };
  await press('ctrl+x tab: focus the pane', '\x18\t', holdsFocus(term, '#91 Open and in review'));
  return { term, press };
};

// Logs each key's times and returns its median.
const medians = (times: Record<string, number[]>) => {
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`pane keys in ms (budget ${BUDGET_MS}): ${JSON.stringify(times)}`);
  return Object.fromEntries(Object.entries(times).map(([name, runs]) => [name, median(runs)]));
};

/**
 * The status row's keys and its menu's, five rounds in one session. Soft asserts report every key that misses.
 */
test(`Each status row and menu key changes the pane within ${BUDGET_MS}ms`, async ({ terminal }) => {
  const times: Record<string, number[]> = {};
  const { term, press } = await focused(terminal, times);
  for (let round = 0; round < ROUNDS; round += 1) {
    await press('Up: the status row', '\x1b[A', ringsStatus(term));
    await press('Enter: open the status menu', '\r', shows(term, 'trigger plain run'));
    await press('Escape: close the status menu', '\x1b', hides(term, 'trigger plain run'));
    await press('Right: the next button', '\x1b[C', ringsOnly(term, 'review'));
    await press('Left: back to the status', '\x1b[D', ringsStatus(term));
    await press('Down: back to the list', '\x1b[B', holdsFocus(term, '#91 Open and in review'));
  }
  const each = medians(times);
  for (const [name, elapsed] of Object.entries(each)) {
    expect.soft(elapsed, `median ms for ${name}, of ${JSON.stringify(each)}`).toBeLessThan(BUDGET_MS);
  }
}, 240_000);

/**
 * Enter opens the issue, read from tf's loop, and Escape goes back to the list. Back from the issue view the ring
 * does not return to #91, so each round is a session of its own.
 */
test(`Opening and leaving an issue changes the pane within ${BUDGET_MS}ms`, async ({ terminal }) => {
  const times: Record<string, number[]> = {};
  for (let round = 0; round < 3; round += 1) {
    const { term, press } = await focused(terminal, times);
    await press('Enter: open the issue', '\r', shows(term, 'Esc back'));
    await press('Escape: back to the list', '\x1b', hides(term, 'Esc back'));
    term.kill();
  }
  const each = medians(times);
  for (const [name, elapsed] of Object.entries(each)) {
    expect.soft(elapsed, `median ms for ${name}, of ${JSON.stringify(each)}`).toBeLessThan(BUDGET_MS);
  }
}, 240_000);

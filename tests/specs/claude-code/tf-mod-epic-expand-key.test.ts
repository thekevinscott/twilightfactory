import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, clickable, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// Whether any cell of `text` is in reverse video.
const anyFocus = (term: Term, text: string) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  term.getByText(text).cells.some(({ row, col }) => term._getCharAt(row, col).reverse);

// The pr-pane/epics fixture: epic #120 with sub-issues #121, #122 and #123, then plain issue #90.
// ctrl+x tab gives the pane the keys, on the epic.
const onEpic = async (terminal: Parameters<typeof startClaude>[0], env: Record<string, string> = {}) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics', ...env }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane \(1\/3\)/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, '#120 Nest the pane')()) {
      throw new Error('#120 does not hold the ring');
    }
  });
  return { term };
};

test("e on an epic's row expands and collapses it, and the bar names the key", async ({ terminal }) => {
  const { term } = await onEpic(terminal);
  await expectTerminal(term.getByText('e expand')).toBeVisible();
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
  await expectTerminal(term.getByText(/▾ .*#120 Nest the pane/)).toBeVisible();
  await expectTerminal(term.getByText('e collapse')).toBeVisible();
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).notToBeVisible();
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane/)).toBeVisible();
  await expectTerminal(term.getByText('e expand')).toBeVisible();
}, 60_000);

test("Left on an epic's row keeps the ring on the epic, never on its disclosure cell", async ({ terminal }) => {
  const { term } = await onEpic(terminal);
  term.write('\x1b[D');
  await sleep(1000);
  expect(holdsFocus(term, '#120 Nest the pane')()).toBe(true);
  expect(anyFocus(term, '▸')).toBe(false);
}, 60_000);

test('A row that is no epic leaves e off the bar, and e there does nothing', async ({ terminal }) => {
  const { term } = await onEpic(terminal);
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  await sleep(500);
  expect(term.getByText(/e (?:expand|collapse)/).cells).toEqual([]);
  term.write('e');
  await sleep(1000);
  await expectTerminal(term.getByText('#121')).notToBeVisible();
  expect(holdsFocus(term, '#90 A plain issue')()).toBe(true);
}, 60_000);

test("Enter on an epic's row opens the epic", async ({ terminal }) => {
  const { term } = await onEpic(terminal);
  term.write('\r');
  await expectTerminal(term.getByText('Esc back')).toBeVisible({ timeout: 15_000 });
}, 60_000);

// Claude Code reports clicks only in fullscreen.
test("A click on the bar's e expand expands the epic", async ({ terminal }) => {
  const { term } = await onEpic(terminal, { CLAUDE_CODE_NO_FLICKER: '1' });
  await expectTerminal(term.getByText('e expand')).toBeVisible();
  // The bar's Button mounts only once the epic holds the ring, well after the epic's row first shows.
  await clickable(Date.now());
  const [{ row, col }] = term.getByText('e expand').cells;
  term.write(`\x1b[<0;${col + 1};${row + 1}M`);
  await sleep(150);
  term.write(`\x1b[<0;${col + 1};${row + 1}m`);
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
}, 60_000);

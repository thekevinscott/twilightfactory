/** The e key expands and collapses epics in the pane (#1030). */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { claudeSession, claudeVersion, clickable, startClaude } from '../../claude-code.ts';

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

// Whether a ring shows anywhere off the prompt's row, so the pane holds the keys.
const paneHoldsKeys = (term: Term) => {
  const prompt = term.getByText('❯').cells[0]?.row;
  return Array.from({ length: 40 }, (_, row) => row).some(
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    row => row !== prompt && Array.from({ length: 160 }, (__, col) => term._getCharAt(row, col)).some(cell => cell.reverse),
  );
};

const ringOn = (term: Term, text: string) =>
  vi.waitFor(
    () => {
      if (!holdsFocus(term, text)()) {
        throw new Error(`${text} does not hold the ring`);
      }
    },
    { timeout: 5000 },
  );

const session = claudeSession(terminal => onEpic(terminal));

// Back to the list with the epic collapsed and the ring on it, as onEpic left them, so each test starts there.
const restore = async ({ term }: { term: Term }) => {
  if (term.getByText('Esc back').cells.length > 0) {
    term.write('\x1b');
    await expectTerminal(term.getByText('Esc back')).notToBeVisible({ timeout: 5000 });
  }
  if (!paneHoldsKeys(term)) {
    term.write('\x18');
    term.write('\t');
  } else if (!holdsFocus(term, '#120 Nest the pane')()) {
    term.write('g');
  }
  await ringOn(term, '#120 Nest the pane');
  if (term.getByText('#121 First child task').cells.length > 0) {
    term.write('e');
    await expectTerminal(term.getByText('#121 First child task')).notToBeVisible({ timeout: 5000 });
    await ringOn(term, '#120 Nest the pane');
  }
};

const shared = () => {
  const started = session();
  onTestFinished(() => restore(started));
  return started;
};

/** One key both ways, with the bar naming the next action, so Kevin can see what e will do (#1030). */
test.skip("e on an epic's row expands and collapses it, and the bar names the key", async () => {
  const { term } = shared();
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

/**
 * The disclosure cell is drawn, not a stop for the ring; landing there would leave the bar with no row's keys (#1030).
 */
test.skip("Left on an epic's row keeps the ring on the epic, never on its disclosure cell", async () => {
  const { term } = shared();
  term.write('\x1b[D');
  // Keys land in order, so e's expansion shows Left was handled; on the disclosure cell e would not expand.
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  expect(anyFocus(term, '▸')).toBe(false);
  expect(anyFocus(term, '▾')).toBe(false);
}, 60_000);

/** e has nothing to expand on a plain issue, so the bar does not offer it and the key is a no-op (#1030). */
test.skip('A row that is no epic leaves e off the bar, and e there does nothing', async () => {
  const { term } = shared();
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  // #90's own key on the bar shows the bar was drawn for #90.
  await expectTerminal(term.getByText('a start an agent')).toBeVisible();
  // #90's keys can land a frame before the epic's e leaves the bar, so wait for that redraw too (#2832).
  await expect.poll(() => term.getByText(/e (?:expand|collapse)/).cells).toEqual([]);
  term.write('e');
  // Up lands on the epic only from #90 with the epic collapsed, so it shows e moved and expanded nothing.
  term.write('\x1b[A');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  await expectTerminal(term.getByText('#121')).notToBeVisible();
}, 60_000);

/** e took over expanding, so Enter keeps its usual job and opens the epic's view (#1030). */
test.skip("Enter on an epic's row opens the epic", async ({ terminal }) => {
  const { term } = await onEpic(terminal);
  term.write('\r');
  await expectTerminal(term.getByText('Esc back')).toBeVisible({ timeout: 15_000 });
}, 60_000);

/**
 * The bar's labels are buttons too, so the mouse can do what the key does. Claude Code reports clicks only in
 * fullscreen (#1030).
 */
test.skip("A click on the bar's e expand expands the epic", async ({ terminal }) => {
  const { term } = await onEpic(terminal, { CLAUDE_CODE_NO_FLICKER: '1' });
  await expectTerminal(term.getByText('e expand')).toBeVisible();
  // The bar's Button mounts only once the epic holds the ring, well after the epic's row first shows.
  await clickable(Date.now());
  const [{ row, col }] = term.getByText('e expand').cells;
  term.write(`\x1b[<0;${col + 1};${row + 1}M`);
  term.write(`\x1b[<0;${col + 1};${row + 1}m`);
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
}, 60_000);

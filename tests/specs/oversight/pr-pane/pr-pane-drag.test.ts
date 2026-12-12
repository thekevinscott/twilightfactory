/** Resizing the pane by dragging its bottom rule with the mouse (#132). */
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const ROWS = 40;
// Below the pane: chat, Pi's input box (3) and Pi's footer (2).

// The tall fixture has 40 open issues, so the pane is always full.
const tallPane = async (terminal: TerminalFactory) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/tall', env: { GH_TOKEN: 'gho_pane' }, cols: 100, rows: ROWS });
  await expectTerminal(term.getByText(/#140\s+●/)).toBeVisible();
  return term;
};

const ruleRow = (term: Term) => term.getViewableBuffer().findIndex(cells => /^─+$/.test(cells.join('')));

const sgr = (button: number, row: number, end: 'M' | 'm' = 'M') => `\x1b[<${button};11;${row + 1}${end}`;
const drag = (term: Term, from: number, to: number) => term.write(sgr(0, from) + sgr(32, to) + sgr(0, to, 'm'));

/** The rule follows the mouse up, and the pane loses the rows it passed. */
test.skip("Dragging the pane's bottom rule up shrinks the pane", async ({ terminal }) => {
  const term = await tallPane(terminal);
  const before = ruleRow(term);
  drag(term, before, before - 5);
  await expect.poll(() => ruleRow(term)).toBe(before - 5);
});

/**
 * The pane starts as tall as chat's floor allows, so it is dragged up first to have room to grow.
 * Dragging to the window's bottom still leaves chat its five rows.
 */
test.skip("Dragging the pane's bottom rule down grows the pane, leaving chat a few rows", async ({ terminal }) => {
  const term = await tallPane(terminal);
  const start = ruleRow(term);
  drag(term, start, start - 10);
  await expect.poll(() => ruleRow(term)).toBe(start - 10);
  const before = start - 10;
  drag(term, before, before + 5);
  await expect.poll(() => ruleRow(term)).toBe(before + 5);
  drag(term, before + 5, ROWS - 1);
  await expect.poll(() => ruleRow(term)).toBe(ROWS - 5 - 5 - 1);
});

/** Only a drag that starts on the rule resizes. A drag over issue rows does nothing to the height. */
test.skip('Dragging from an issue row leaves the pane height alone', async ({ terminal }) => {
  const term = await tallPane(terminal);
  const before = ruleRow(term);
  drag(term, before - 2, before - 6);
  drag(term, before, before - 1);
  await expect.poll(() => ruleRow(term)).toBe(before - 1);
});

/**
 * Leaving the pane after a reload gives focus back to the live input box, not to Pi's "Reloading…" box that no longer
 * exists (#509).
 */
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

const HINT = '↑↓ move · Enter open · Esc back';

// In the pr-pane/recent fixture #91 is the newest open issue, on the row just above the pane's bottom rule.
const reloaded = async (terminal: TerminalFactory) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 40 });
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible();
  term.write('/tf-reload');
  term.keyEnter();
  await expectTerminal(term.getByText('Reloaded keybindings')).toBeVisible();
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible();
  const ruleLine = () => term.getViewableBuffer()[(term.getByText(/#91\s+●/).cells[0]?.row ?? -1) + 1].join('');
  return { term, ruleLine };
};

/** Esc leaves the pane, and what Kevin types next must show up, not go to a dead box. */
test.skip('Typing reaches the input box after Esc leaves the pane, after a reload', async ({ terminal }) => {
  const { term, ruleLine } = await reloaded(terminal);
  term.keyUp();
  await expect.poll(ruleLine).toContain(HINT);
  term.keyEscape();
  await expect.poll(ruleLine).not.toContain(HINT);
  term.write('typed after reload');
  await expectTerminal(term.getByText('typed after reload')).toBeVisible();
});

/** Typing while the pane has focus also hands focus back, and the text lands in the input box. */
test.skip('A letter typed in the pane reaches the input box, after a reload', async ({ terminal }) => {
  const { term, ruleLine } = await reloaded(terminal);
  term.keyUp();
  await expect.poll(ruleLine).toContain(HINT);
  term.write('typed from the pane after reload');
  await expectTerminal(term.getByText('typed from the pane after reload')).toBeVisible();
});

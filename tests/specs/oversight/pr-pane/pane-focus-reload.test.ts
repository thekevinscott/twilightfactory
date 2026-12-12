/** The pane keeps taking focus from the input box after `/tf-reload`, which once rebuilt the keys without it (#504). */
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const HINT = '↑↓ move · Enter open · Esc back';

/** In the pr-pane/recent fixture #91 is the newest open issue, on the row just above the pane's bottom rule, where the key hint shows. */
test.skip('Up from the empty input box still takes the pane after a reload', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 40 });
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible();
  term.write('/tf-reload');
  term.keyEnter();
  await expectTerminal(term.getByText('Reloaded keybindings')).toBeVisible();
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible();
  const ruleLine = () => term.getViewableBuffer()[(term.getByText(/#91\s+●/).cells[0]?.row ?? -1) + 1].join('');
  term.keyUp();
  await expect.poll(ruleLine).toContain(HINT);
});

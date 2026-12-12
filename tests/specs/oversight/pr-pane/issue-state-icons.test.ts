/** Issue state as an icon rather than a word, so the pane's rows stay narrow and easy to scan (#195). */
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

const pane = async (terminal: TerminalFactory) =>
  (await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 40 })).term;

/** An unclaimed open issue shows a dim ●, and no row spells out "open". */
test.skip('It marks open issues nobody has claimed with a dim ● instead of a word', async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#91\s+●\s+Open and in review/)).toBeVisible();
  await expectTerminal(term.getByText(/#9\d\s+open\s/)).notToBeVisible();
});

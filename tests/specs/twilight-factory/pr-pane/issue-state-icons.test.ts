import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const pane = (terminal) => startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 40 }).term;

test('It marks open issues with 🟢 and closed issues with 🟣 instead of words', async ({ terminal }) => {
  const term = pane(terminal);
  await expectTerminal(term.getByText(/#91\s+🟢\s+Open and in review/)).toBeVisible();
  await expectTerminal(term.getByText(/#85\s+🟣\s+Closed on the 22nd/)).toBeVisible();
  await expectTerminal(term.getByText(/#9\d\s+open\s/)).notToBeVisible();
  await expectTerminal(term.getByText(/#8\d\s+closed\s/)).notToBeVisible();
});

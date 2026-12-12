/**
 * How the pane's issue list and chat share the window: issues take rows first, and chat keeps a floor of five rows
 * (#365).
 */
import { expect } from 'vitest';
import { expect as expectTerminal, type Terminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

// Issues take rows before chat. Below the pane: chat's floor of 5 rows, Pi's input box (3) and Pi's footer (2).
const start = async (terminal: TerminalFactory, fixture: string, rows: number) => {
  const { term } = await startTf(terminal, { fixture, env: { GH_TOKEN: 'gho_pane' }, cols: 100, rows });
  await waitForStatus(term, /🟢\s+tests running \(plain\)/);
  return term;
};
const line = (term: Terminal, row: number) => term.getViewableBuffer()[row].join('');

/**
 * pr-pane/many has 12 open issues, #112 down to #101. They all fit, so none fold into "+N more" and the rule sits
 * right below the last.
 */
test.skip('The issue list grows to show every issue, leaving chat the rest', async ({ terminal }) => {
  const term = await start(terminal, 'pr-pane/many', 30);
  await expectTerminal(term.getByText(/#112\s+●/)).toBeVisible();
  await expectTerminal(term.getByText(/#101\s+●/)).toBeVisible();
  await expectTerminal(term.getByText(/\+\d+ more/)).notToBeVisible();
  expect(line(term, 1)).toMatch(/#101\s+●/);
  expect(line(term, 12)).toMatch(/#112\s+●/);
  expect(line(term, 13)).toMatch(/^─+$/);
});

/**
 * pr-pane/tall has 40 open issues, #140 down to #101. Issues fill down to chat's floor, and only the rest fold into
 * "+N more" at the top.
 */
test.skip('Issues fill the window down to chat at its floor before folding into +N more', async ({ terminal }) => {
  const term = await start(terminal, 'pr-pane/tall', 40);
  await expectTerminal(term.getByText('+13 more')).toBeVisible();
  expect(line(term, 1)).toMatch(/\+13 more/);
  expect(line(term, 2)).toMatch(/#114\s+●/);
  expect(line(term, 28)).toMatch(/#140\s+●/);
  expect(line(term, 29)).toMatch(/^─+$/);
});

/** On a 24-row window chat still gets its floor, so the issue list shrinks rather than chat. */
test.skip('On a short window chat keeps its floor and issues take the rest', async ({ terminal }) => {
  const term = await start(terminal, 'pr-pane/tall', 24);
  await expectTerminal(term.getByText('+29 more')).toBeVisible();
  expect(line(term, 1)).toMatch(/\+29 more/);
  expect(line(term, 2)).toMatch(/#130\s+●/);
  expect(line(term, 12)).toMatch(/#140\s+●/);
  expect(line(term, 13)).toMatch(/^─+$/);
});

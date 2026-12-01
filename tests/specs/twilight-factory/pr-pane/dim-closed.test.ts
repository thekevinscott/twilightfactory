import { expect as expectTerminal } from 'curtaincall';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const pane = (terminal) => startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 40 }).term;

// Pi's dim token is faint (SGR 2) in the default theme. curtaincall's cell style has no faint flag, so this reads xterm's cell.
const faint = (term, text: string) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall exposes no public faint check.
  term.getByText(text).cells.every(({ row, col }) => term._line(row).getCell(col).isDim() !== 0);

test('It dims closed issue rows and keeps their 🟣', async ({ terminal }) => {
  const term = pane(terminal);
  await expectTerminal(term.getByText(/#82\s+🟣\s+Closed on the 18th/)).toBeVisible();
  await expect.poll(() => faint(term, 'Closed on the 18th')).toBe(true);
  expect(faint(term, 'Open and in review')).toBe(false);
});

/** Each issue-row state has its own icon: unclaimed, open pull request, and the two ways a sub-issue closes (#439). */
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

// The pr-pane/issue-states fixture: #50 is open with nothing on it, open pull request #60 closes #51,
// and epic #52's sub-issues are #53, closed as completed, and #54, closed as not planned.
const start = async (terminal: TerminalFactory) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/issue-states',
    env: { GH_TOKEN: 'gho_issue_states', TF_POLL_MS: '50' },
    cols: 120,
    rows: 40,
  });
  return term;
};

type Term = Awaited<ReturnType<typeof startTf>>['term'];

// biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's color
const color = (term: Term, cell?: { row: number; col: number }) => cell && term._getCharAt(cell.row, cell.col).fg;

/** The ● takes the same colour as the issue number, so an idle issue doesn't draw the eye. */
test.skip('An open issue nobody has claimed shows a quiet, dim ●', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#50\s+●\s+Nobody has claimed this/)).toBeVisible({ timeout: 15_000 });
  const [number] = term.getByText('#50').cells;
  const [circle] = term.getByText(/●\s+Nobody has claimed this/).cells;
  expect(circle?.row).toBe(number?.row);
  expect(color(term, circle)).toBe(color(term, number));
}, 30_000);

/** ● is one cell wide and emoji are two. Padding it keeps every title starting in the same column. */
test.skip('The ● is padded to emoji width, so titles stay in one column', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#51\s+🏷️\s+Its pull request is open/)).toBeVisible({ timeout: 15_000 });
  const unclaimed = term.getByText('Nobody has claimed this').cells[0]?.col;
  const pr = term.getByText('Its pull request is open').cells[0]?.col;
  expect(unclaimed).toBe(pr);
}, 30_000);

/** An issue with an open pull request that closes it shows that work is under way. */
test.skip('An open issue whose closing pull request is open shows 🏷️', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#51\s+🏷️\s+Its pull request is open/)).toBeVisible({ timeout: 15_000 });
}, 30_000);

/** Under an expanded epic, a sub-issue that was done reads differently from one that was dropped. */
test.skip('A sub-issue closed as completed shows ✅, and one closed as not planned shows 🚫', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#52\s+●/)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  term.keyRight();
  await expectTerminal(term.getByText(/#53\s+✅\s+Done by a merged pull request/)).toBeVisible();
  await expectTerminal(term.getByText(/#54\s+🚫\s+Closed as not planned/)).toBeVisible();
}, 30_000);

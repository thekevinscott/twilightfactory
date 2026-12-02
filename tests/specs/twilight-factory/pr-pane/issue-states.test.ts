import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

// The pr-pane/issue-states fixture: #50 is open with nothing on it, open pull request #60 closes #51,
// and epic #52's sub-issues are #53, closed as completed, and #54, closed as not planned.
const start = async (terminal) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/issue-states',
    env: { GH_TOKEN: 'gho_issue_states', TF_POLL_MS: '50' },
    cols: 120,
    rows: 40,
  });
  return term;
};

test('An open issue nobody has claimed shows 📥', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#50\s+📥\s+Nobody has claimed this/)).toBeVisible({ timeout: 15_000 });
}, 30_000);

test('An open issue whose closing pull request is open shows 🔀', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#51\s+🔀\s+Its pull request is open/)).toBeVisible({ timeout: 15_000 });
}, 30_000);

test('A sub-issue closed as completed shows ✅, and one closed as not planned shows 🚫', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#52\s+📥/)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  term.keyRight();
  await expectTerminal(term.getByText(/#53\s+✅\s+Done by a merged pull request/)).toBeVisible();
  await expectTerminal(term.getByText(/#54\s+🚫\s+Closed as not planned/)).toBeVisible();
}, 30_000);

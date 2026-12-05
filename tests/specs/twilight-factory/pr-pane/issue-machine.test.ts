import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

// The pr-pane/needs-kevin fixture: draft pull request #61 waits on Kevin's approval and closes #55;
// draft pull request #62 closes #56 and asks for nothing.
const start = async (terminal) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/needs-kevin',
    env: { GH_TOKEN: 'gho_needs_kevin', TF_POLL_MS: '50' },
    cols: 120,
    rows: 40,
  });
  return term;
};

test("An issue whose draft pull request waits on Kevin's approval shows 🙋", async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#55\s+🙋\s+Its draft waits on Kevin/)).toBeVisible({ timeout: 15_000 });
}, 30_000);

test('An issue whose closing pull request is a draft shows 🏷️, not ●', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#56\s+🏷️\s+Its draft is in progress/)).toBeVisible({ timeout: 15_000 });
}, 30_000);

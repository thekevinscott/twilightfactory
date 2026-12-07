import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

// The pr-pane/needs-kevin fixture: draft pull request #61 opens with "Needs Kevin's approval" and closes #55;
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

// #1233: no pull request waits on Kevin, so an approval line on a draft no longer asks for him.
test("An issue whose draft pull request asks for Kevin's approval shows 🏷️, not 🙋", async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#55\s+🏷️\s+Its draft waits on Kevin/)).toBeVisible({ timeout: 15_000 });
}, 30_000);

test('An issue whose closing pull request is a draft shows 🏷️, not ●', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#56\s+🏷️\s+Its draft is in progress/)).toBeVisible({ timeout: 15_000 });
}, 30_000);

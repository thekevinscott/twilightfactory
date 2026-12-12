/**
 * Issue rows for issues whose closing pull request is a draft, which show the open-pull-request 🏷️ like any other
 * (#463, #1233).
 */
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

// The pr-pane/needs-kevin fixture: draft pull request #61 opens with "Needs Kevin's approval" and closes #55;
// draft pull request #62 closes #56 and asks for nothing.
const start = async (terminal: TerminalFactory) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/needs-kevin',
    env: { GH_TOKEN: 'gho_needs_kevin', TF_POLL_MS: '50' },
    cols: 120,
    rows: 40,
  });
  return term;
};

/** No pull request waits on Kevin (#1233), so an approval line on a draft no longer asks for him with 🙋. */
test.skip("An issue whose draft pull request asks for Kevin's approval shows 🏷️, not 🙋", async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#55\s+🏷️\s+Its draft waits on Kevin/)).toBeVisible({ timeout: 15_000 });
}, 30_000);

/** A draft is a pull request in progress, so its issue is no longer shown as untouched. */
test.skip('An issue whose closing pull request is a draft shows 🏷️, not ●', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/#56\s+🏷️\s+Its draft is in progress/)).toBeVisible({ timeout: 15_000 });
}, 30_000);

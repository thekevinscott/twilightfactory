import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

// An issue is open with its fix PR #238, but this tf started no fixer for it, as after a restart. The status says
// fixing; nothing on screen mentions a fixer.
test('With no agent attached to the status, there is no agent cell', async ({ terminal }) => {
  const term = await waitForStatus((await startTf(terminal, { fixture: 'state/red-fixing', env: { GH_TOKEN: 'gho_footer' } })).term, /🟠\s+fixing #237/);
  // Not inside a hyphenated word: pi's footer shows the git branch, which may contain "fixer".
  await expectTerminal(term.getByText(/(?<![\w-])fixer(?![\w-])(?! on #237)/)).notToBeVisible();
});

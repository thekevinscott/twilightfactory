/**
 * The status row while a tests run on main is in progress: the green dot, "tests running" and the run's kind (#233).
 */
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

const status = async (terminal: TerminalFactory, fixture: string) => (await startTf(terminal, { fixture, env: { GH_TOKEN: 'gho_pane' }, cols: 120 })).term;

/** A run in progress is normal flow, not a fix, so it never shows as fixing or stuck. */
test.skip('It shows the green dot, with tests running and the kind as a detail, while a plain run is in progress', async ({ terminal }) => {
  const term = await waitForStatus(await status(terminal, 'pr-pane/recent'), /🟢\s+tests running \(plain\)/);
  await expectTerminal(term.getByText(/🟠\s+fixing|🔴\s+stuck/)).notToBeVisible();
});

/** The kind tells a measured run apart from a plain one. */
test.skip('It shows the green dot, with tests running and the kind as a detail, while a measured run is in progress', async ({ terminal }) =>
  waitForStatus(await status(terminal, 'pr-pane/tests-running-measured'), /🟢\s+tests running \(measured\)/));

/** With nothing running and nothing to fix, the dot shows alone. */
test.skip('It shows the green dot when it stops with no run in progress and no fix under way', async ({ terminal }) => {
  const term = await waitForStatus(await status(terminal, 'pr-pane/green-recent'), /🟢/);
  await expectTerminal(term.getByText('tests running')).notToBeVisible();
});

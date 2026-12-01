import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const status = async (terminal, fixture: string) => (await startTf(terminal, { fixture, env: { GH_TOKEN: 'gho_pane' }, cols: 120 })).term;

test('It says tests are running, with the kind, while a plain run is in progress', async ({ terminal }) => {
  const term = await waitForStatus(await status(terminal, 'pr-pane/recent'), /🟡\s+tests running \(plain\)/);
  await expectTerminal(term.getByText(/🟢\s+flowing/)).notToBeVisible();
});

test('It says tests are running, with the kind, while a measured run is in progress', async ({ terminal }) =>
  waitForStatus(await status(terminal, 'pr-pane/tests-running-measured'), /🟡\s+tests running \(measured\)/));

test('It says flowing, in green, when it stops with no run in progress and no fix under way', async ({ terminal }) => {
  const term = await waitForStatus(await status(terminal, 'pr-pane/green-recent'), /🟢\s+flowing/);
  await expectTerminal(term.getByText('tests running')).notToBeVisible();
});

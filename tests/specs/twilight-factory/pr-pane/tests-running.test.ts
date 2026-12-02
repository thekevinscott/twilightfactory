import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const status = async (terminal, fixture: string) => (await startTf(terminal, { fixture, env: { GH_TOKEN: 'gho_pane' }, cols: 120 })).term;

test('It shows the halftone band, with tests running and the kind as a detail, while a plain run is in progress', async ({ terminal }) => {
  const term = await waitForStatus(await status(terminal, 'pr-pane/recent'), /🟢\s+[·•●#\d]{12} · tests running \(plain\)/);
  await expectTerminal(term.getByText(/🟠\s+fixing|🔴\s+stuck/)).notToBeVisible();
});

test('It shows the halftone band, with tests running and the kind as a detail, while a measured run is in progress', async ({ terminal }) =>
  waitForStatus(await status(terminal, 'pr-pane/tests-running-measured'), /🟢\s+[·•●#\d]{12} · tests running \(measured\)/));

test('It shows the halftone band, in green, when it stops with no run in progress and no fix under way', async ({ terminal }) => {
  const term = await waitForStatus(await status(terminal, 'pr-pane/green-recent'), /🟢\s+[·•●#\d]{12}/);
  await expectTerminal(term.getByText('tests running')).notToBeVisible();
});

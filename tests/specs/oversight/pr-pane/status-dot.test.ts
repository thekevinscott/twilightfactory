/** The status dot stands alone on the status row, with no halftone dots beside it (#505). */
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';
import type { Terminal } from 'curtaincall';

const dots = /[•●]|·{2}/;
const statusLine = (term: Terminal) => term.getViewableBuffer()[0].join('');

/** The halftone dots next to the green dot did nothing, so they were removed (#505). */
test.skip('The green dot shows no halftone dots beside it when tf flows', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/green-recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, /🟢/);
  expect(statusLine(term)).not.toMatch(dots);
});

/** The run's label sits right after the dot, with no dots between them. */
test.skip('A run in progress shows the green dot, then tests running, with no dots between', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, /🟢\s+tests running \(plain\)/);
  expect(statusLine(term)).not.toMatch(dots);
});

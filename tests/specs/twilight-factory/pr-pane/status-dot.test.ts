import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// #505: the halftone dots next to the green dot did nothing, so the dot stands alone.
const dots = /[•●]|·{2}/;
const statusLine = (term) => term.getViewableBuffer()[0].join('');

test('The green dot shows no halftone dots beside it when tf flows', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/green-recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, /🟢/);
  expect(statusLine(term)).not.toMatch(dots);
});

test('A run in progress shows the green dot, then tests running, with no dots between', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, /🟢\s+tests running \(plain\)/);
  expect(statusLine(term)).not.toMatch(dots);
});

import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';
import { label } from '../../../packages/twilight-factory/src/status-row.ts';

test('startTf returns once tf has drawn its status row, so a spec asserts on tf and not on its startup', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', env: { GH_TOKEN: 'gho_launch' } });
  expect(term.getByText(/\srelease(?: due)?\s*$/).cells).not.toEqual([]);
});

test('startTf returns once tf has its first GitHub data, so a spec does not wait out tf reading GitHub', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', env: { GH_TOKEN: 'gho_launch' } });
  // The emoji's cell width changes the gap after it, as in the other status patterns.
  const checking = new RegExp(label('…', undefined, []).split(' ').join('\\s+'));
  expect(term.getByText(checking).cells).toEqual([]);
});

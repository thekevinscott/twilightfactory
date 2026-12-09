/** The `startTf` spec helper, which waits until tf is ready so specs assert on tf and not on its startup (#332). */
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';
import { label } from '../../../packages/twilight-factory/src/status-row.ts';

/** Specs that start tf skip the race against its first draw. */
test('startTf returns once tf has drawn its status row, so a spec asserts on tf and not on its startup', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', env: { GH_TOKEN: 'gho_launch' } });
  expect(term.getByText(/\srelease(?: due)?\s*$/).cells).not.toEqual([]);
});

/** The status row is past its checking label by the time `startTf` returns, so specs don't each wait out tf's first GitHub read. */
test('startTf returns once tf has its first GitHub data, so a spec does not wait out tf reading GitHub', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', env: { GH_TOKEN: 'gho_launch' } });
  // The emoji's cell width changes the gap after it, as in the other status patterns.
  const checking = new RegExp(label('…', undefined, []).split(' ').join('\\s+'));
  expect(term.getByText(checking).cells).toEqual([]);
});

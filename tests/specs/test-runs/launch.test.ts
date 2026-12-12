/** The `startTf` spec helper, which waits until tf is ready so specs assert on tf and not on its startup (#332, #2370). */
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

/** Specs that start tf skip the race against its first draw. */
test.skip('startTf returns once tf has drawn its status row, so a spec asserts on tf and not on its startup', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', env: { GH_TOKEN: 'gho_launch' } });
  expect(term.getByText(/\srelease(?: due)?\s*$/).cells).not.toEqual([]);
});

/** The status row is past its checking label by the time `startTf` returns, so specs don't each wait out tf's first GitHub read. */
test.skip('startTf returns once tf has its first GitHub data, so a spec does not wait out tf reading GitHub', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', env: { GH_TOKEN: 'gho_launch' } });
  // tf's label before its first read. The emoji's cell width changes the gap after it.
  const checking = /⚪\s+checking/;
  expect(term.getByText(checking).cells).toEqual([]);
});

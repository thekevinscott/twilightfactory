import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

test('startTf returns once tf has drawn its status row, so a spec asserts on tf and not on its startup', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', env: { GH_TOKEN: 'gho_launch' } });
  expect(term.getByText(/\srelease(?: due)?\s*$/).cells).not.toEqual([]);
});

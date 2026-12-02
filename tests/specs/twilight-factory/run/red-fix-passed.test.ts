import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// The red plain run is on aaa. main's head bbb merges the latest fix, PR #11 (labeled run-ci) on branch head fff, and
// bbb's tree is fff's. The fix's own run passed, so main's code already passed: tf counts main as green and dispatches
// nothing (#498).
test('It counts main as green, without a new run, once the latest fix merges and its own run passed on the same code', async ({ terminal }) => {
  const { term, log } = await startTf(terminal, { fixture: 'run/red-fix-passed', env: { GH_TOKEN: 'gho_fix_passed' } });
  await waitForStatus(term, /🟢\s+.*release/);
  const requests = requestLog(log);
  expect(requests.some(({ url }) => url.includes('head_sha=fff'))).toBe(true);
  expect(requests.some(({ method, url }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches'))).toBe(false);
});

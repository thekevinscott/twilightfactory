/** tf reruns tests on main once a fix for a failed run merges (#185). */
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

/** The failed plain run is on aaa and main's head is bbb, so the fix has merged since. tf dispatches the same kind of run to see if the fix worked. */
test('It reruns the kind of run that went red once a fix has merged to main', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'run/red-fixed', log: requests.log, env: { GH_TOKEN: 'gho_run' } });
  const dispatch = await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches'));
  expect(JSON.parse(dispatch.body as string)).toEqual({ ref: 'main', inputs: { kind: 'plain' } });
});

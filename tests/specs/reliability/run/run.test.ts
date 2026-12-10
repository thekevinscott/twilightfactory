/** When tf starts a plain tests run on main. */
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

/** The fixture's measured run is dated 2099, so it always counts as within the last day, and a plain run is what's due. */
test('It starts a plain run on main when a plain run is due', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'run/go-plain', log: requests.log, env: { GH_TOKEN: 'gho_run' } });
  const dispatch = await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches'));
  expect(JSON.parse(dispatch.body as string)).toEqual({ ref: 'main', inputs: { kind: 'plain' } });
});

/** A main with no runs at all still gets a plain run, not a stall waiting for history. */
test('It starts a plain run on main when main has no runs', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'run/go-measured', log: requests.log, env: { GH_TOKEN: 'gho_run' } });
  const dispatch = await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches'));
  expect(JSON.parse(dispatch.body as string)).toEqual({ ref: 'main', inputs: { kind: 'plain' } });
});

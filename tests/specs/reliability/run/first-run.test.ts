/** tf on a repository whose main has never run tests (#1326). */
import { expect, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');
const isRuns = ({ url }: { url: string }) => url.includes('/actions/workflows/tests.yml/runs');

/** With no tests run on main, tf read no head and its dispatch failed on the statuses of ref "" (#1326). A new repository must still get its first run. */
test('tf dispatches the first tests run on a repo whose main has none', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'run/no-runs', log: requests.log, env: { GH_TOKEN: 'gho_first_run', TF_REFRESH_MS: '200' } });
  await vi.waitFor(
    () => {
      if (requestLog(requests.log).filter(isRuns).length < 3) {
        throw new Error('too few refreshes');
      }
    },
    { timeout: 10_000 },
  );
  expect(
    requestLog(requests.log)
      .filter(isDispatch)
      .map(({ body }) => JSON.parse(body as string)),
  ).toContainEqual({ ref: 'main', inputs: { kind: 'plain' } });
}, 30_000);

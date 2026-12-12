/** tf on a repository whose main has never run tests (#1326). */
import { expect, test, vi } from 'vitest';

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

/** With no tests run on main, tf read no head and its dispatch failed on the statuses of ref "" (#1326). A new repository must still get its first run. The spec waits on the dispatch itself, since a slow runner can reach a fixed refresh count before tf dispatches (#3182). */
test.skip('tf dispatches the first tests run on a repo whose main has none', async () => {
  const requests = await proxyRequests();
  runTf({ fixture: 'run/no-runs', log: requests.log, env: { GH_TOKEN: 'gho_first_run', TF_REFRESH_MS: '200', TF_WATCH_MS: '200' } });
  await vi.waitFor(
    () => {
      if (!requestLog(requests.log).some(isDispatch)) {
        throw new Error('no dispatch yet');
      }
    },
    { timeout: 20_000 },
  );
  expect(
    requestLog(requests.log)
      .filter(isDispatch)
      .map(({ body }) => JSON.parse(body as string)),
  ).toContainEqual({ ref: 'main', inputs: { kind: 'plain' } });
}, 30_000);

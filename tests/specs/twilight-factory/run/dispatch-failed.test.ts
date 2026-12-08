import { expect, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');
const isMark = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/statuses/bbb');

// #1343: GitHub refuses the dispatch, so tf marks the head's tf/tests status as an error for the pane to show.
test("When GitHub refuses tf's dispatch of tests on main, tf marks the head's tf/tests status as an error", async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'run/dispatch-refused', log: requests.log, env: { GH_TOKEN: 'gho_refused', TF_REFRESH_MS: '200' } });
  await vi.waitFor(
    () => {
      if (requestLog(requests.log).filter(isDispatch).length < 2) {
        throw new Error('too few dispatches');
      }
    },
    { timeout: 10_000 },
  );
  const marks = requestLog(requests.log)
    .filter(isMark)
    .map(({ body }) => JSON.parse(body as string));
  expect(marks).toContainEqual(expect.objectContaining({ context: 'tf/tests', state: 'error' }));
}, 30_000);

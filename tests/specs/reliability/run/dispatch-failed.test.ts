/** What tf does when GitHub refuses its dispatch of tests on main (#1343). */
import { expect, test, vi } from 'vitest';

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');
const isMark = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/statuses/bbb');

/** tf marks the head's `tf/tests` status as an error, so the pane can show the refusal instead of a silent stall (#1343). */
test.skip("When GitHub refuses tf's dispatch of tests on main, tf marks the head's tf/tests status as an error", async () => {
  const requests = await proxyRequests();
  runTf({ fixture: 'run/dispatch-refused', log: requests.log, env: { GH_TOKEN: 'gho_refused', TF_REFRESH_MS: '200' } });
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

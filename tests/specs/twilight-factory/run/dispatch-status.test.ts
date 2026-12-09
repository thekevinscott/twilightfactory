/**
 * tf marks main's head with a `tf/tests` commit status when it dispatches, so a restarted tf knows a run is on its way before GitHub lists it (#385).
 */
import { expect, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');
const isRuns = ({ url }: { url: string }) => url.includes('/actions/workflows/tests.yml/runs');

const refreshes = async (log: string, count: number) => {
  const before = requestLog(log).filter(isRuns).length;
  await vi.waitFor(
    () => {
      if (requestLog(log).filter(isRuns).length < before + count) {
        throw new Error('too few refreshes');
      }
    },
    { timeout: 10_000 },
  );
};

/** The mark is what later ticks, and later tf processes, read to avoid a second dispatch. */
test('Right after it dispatches tests on main, tf marks the head with a tf/tests commit status', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'run/go-plain', log: requests.log, env: { GH_TOKEN: 'gho_mark' } });
  const status = await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/statuses/bbb'));
  expect(JSON.parse(status.body as string)).toMatchObject({ context: 'tf/tests' });
});

/** The status is dated 2099, so it is always fresh. The tf that set it may have quit before GitHub listed the run, and a new tf must not dispatch again. */
test('A fresh tf does not dispatch tests on a head that already carries a recent tf/tests status', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'run/dispatched-recently',
    log: requests.log,
    env: { GH_TOKEN: 'gho_marked', TF_REFRESH_MS: '200', TF_WATCH_MS: '200' },
  });
  await refreshes(requests.log, 5);
  expect(requestLog(requests.log).filter(isDispatch)).toEqual([]);
}, 30_000);

/** The status is dated 2000 and no run lists for the head, so the dispatch was lost. tf tries again instead of waiting forever. */
test("tf dispatches again when the head's tf/tests status is old and no run came of it", async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'run/dispatched-stale', log: requests.log, env: { GH_TOKEN: 'gho_stale' } });
  const dispatch = await requests.next(isDispatch);
  expect(JSON.parse(dispatch.body as string)).toEqual({ ref: 'main', inputs: { kind: 'plain' } });
});

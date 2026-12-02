import { expect, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

interface Logged { method: string; url: string; body: string }

const isClose = ({ method, url }: Logged) => method === 'PATCH' && /\/issues\/\d+$/.test(url);

// The pr-pane/epic-close fixture: epic #130 whose sub-issues are all closed (#131 completed, #132 not planned),
// epic #140 with #141 still open, and plain issue #90 with no sub-issues.
test('It closes an open epic once every sub-issue is closed, and leaves the others open', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'pr-pane/epic-close', log: requests.log, env: { GH_TOKEN: 'gho_epic_close', TF_REFRESH_MS: '200' } });
  const close = await requests.next(isClose);
  expect(close.url).toMatch(/\/issues\/130$/);
  expect(JSON.parse(close.body as string)).toEqual({ state: 'closed', state_reason: 'completed' });
  const isList = ({ method, url }: Logged) => method === 'GET' && /\/issues\?/.test(url) && url.includes('state=open');
  const lists = requestLog(requests.log).filter(isList).length;
  await vi.waitFor(() => {
    if (requestLog(requests.log).filter(isList).length < lists + 3) { throw new Error('too few refreshes'); }
  }, { timeout: 10_000 });
  const closed = requestLog(requests.log).filter(isClose).map(request => request.url.replace(/.*\/issues\//, '#'));
  expect(closed).not.toContain('#140');
  expect(closed).not.toContain('#90');
});

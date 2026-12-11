/** tf turning on auto-merge for pull requests that were already open when it started (#434). */
import { expect, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

const isMutation =
  (name: string) =>
  ({ method, url, body }: { method: string; url: string; body: string }) =>
    method === 'POST' && url.endsWith('/graphql') && String(body).includes(name);
const isEnable = isMutation('enablePullRequestAutoMerge');
const isReady = isMutation('markPullRequestReady');
const idOf = (request: { body?: unknown }) => JSON.parse(request.body as string).variables.pullRequestId as string;

/**
 * Every pull request is stamped 2020, long before tf starts: #34 already has auto-merge, #35 has none, #36 is a draft. #35 gets
 * the mutation, and #36 is marked ready before it gets it, since no pull request waits on Kevin (#1233). #34 never gets it,
 * across several refreshes.
 */
test('It turns on auto-merge for an open pull request that was opened before tf started', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'auto-merge/before-start', log: requests.log, env: { GH_TOKEN: 'gho_auto_merge_level', TF_WATCH_MS: '200' } });
  const mutation = await requests.next(isEnable);
  expect(JSON.parse(mutation.body as string).variables).toEqual({ pullRequestId: 'PR_node35', mergeMethod: 'MERGE' });
  const isList = ({ method, url }: { method: string; url: string }) => method === 'GET' && url.includes('/pulls?') && url.includes('state=open');
  const lists = requestLog(requests.log).filter(isList).length;
  await vi.waitFor(
    () => {
      const enabled = requestLog(requests.log).filter(isEnable).map(idOf);
      if (requestLog(requests.log).filter(isList).length < lists + 3 || !enabled.includes('PR_node36')) {
        throw new Error('too few refreshes');
      }
    },
    { timeout: 10_000 },
  );
  const log = requestLog(requests.log);
  const ids = log.filter(isEnable).map(idOf);
  expect(ids).not.toContain('PR_node34');
  const draft = log.filter(request => isReady(request) || isEnable(request)).filter(request => idOf(request) === 'PR_node36');
  expect(isReady(draft[0])).toBe(true);
});

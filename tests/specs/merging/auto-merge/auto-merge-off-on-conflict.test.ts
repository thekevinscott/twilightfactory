/**
 * tf turning auto-merge off on a pull request that conflicts with main, before anything works on it (#915, #1198). It
 * replaces, from outside, the pull-request machine's unit row for a conflict with auto-merge on (#2372).
 */
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const isDisable = ({ method, url, body }: { method: string; url: string; body: string }) =>
  method === 'POST' && url.endsWith('/graphql') && String(body).includes('disablePullRequestAutoMerge');

/**
 * #33 has auto-merge on and GitHub says it conflicts. tf turns auto-merge off first, so a half-done fix of the
 * conflict can't land, and never turns it back on while the conflict stands.
 */
test('It turns auto-merge off on a pull request that conflicts with main', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'auto-merge/conflicted', log: requests.log, env: { GH_TOKEN: 'gho_auto_merge_conflicted', TF_POLL_MS: '50' } });
  const mutation = await requests.next(isDisable);
  expect(JSON.parse(mutation.body as string).variables).toEqual({ pullRequestId: 'PR_node33' });
  expect(requestLog(requests.log).some(({ body }) => String(body).includes('enablePullRequestAutoMerge'))).toBe(false);
});

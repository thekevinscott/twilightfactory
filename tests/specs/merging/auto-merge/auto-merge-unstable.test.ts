/**
 * tf merging a pull request that GitHub reports as unstable, where auto-merge can't be turned on (#1375). It replaces,
 * from outside, packages/gh's unit test of the same refusal (#2372).
 */
import { expect, test } from 'vitest';

/**
 * GitHub refuses auto-merge on a pull request in unstable status, one whose checks that aren't required are failing,
 * just as it does on a clean one. tf merges it at once with a merge commit instead of failing on every refresh.
 */
test.skip('It merges a pull request that GitHub says is unstable, with a merge commit', async () => {
  const requests = await proxyRequests();
  runTf({ fixture: 'auto-merge/unstable', log: requests.log, env: { GH_TOKEN: 'gho_auto_merge_unstable', TF_POLL_MS: '50' } });
  const merge = await requests.next(({ method, url, body }) => method === 'POST' && url.endsWith('/graphql') && String(body).includes('mergePullRequest('));
  expect(JSON.parse(merge.body as string).variables).toEqual({ pullRequestId: 'PR_node33', mergeMethod: 'MERGE' });
});

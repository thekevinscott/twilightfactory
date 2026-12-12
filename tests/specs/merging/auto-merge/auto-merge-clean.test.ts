/** tf merging a pull request that GitHub reports as clean, where auto-merge can't be turned on. */
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

/**
 * GitHub refuses auto-merge on a pull request that can merge now, so tf merges it itself, as `gh pr merge --auto` does. No
 * auto-merge warning shows in the pane.
 */
test.skip('It merges a pull request that GitHub says is already clean, with no warning', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, { fixture: 'auto-merge/clean', log: requests.log, env: { GH_TOKEN: 'gho_auto_merge', TF_POLL_MS: '50' } });
  const merge = await requests.next(({ method, url, body }) => method === 'POST' && url.endsWith('/graphql') && String(body).includes('mergePullRequest('));
  expect(JSON.parse(merge.body as string).variables).toEqual({ pullRequestId: 'PR_node33', mergeMethod: 'MERGE' });
  // A warning would land as the merge answers. Two polls later it would be on screen.
  for (let poll = 0; poll < 2; poll += 1) {
    const earlier = new Set(requestLog(requests.log));
    await requests.next(request => !earlier.has(request) && request.method === 'GET' && request.url.includes('/pulls?'));
  }
  await expectTerminal(term.getByText('auto-merge #33')).notToBeVisible();
});

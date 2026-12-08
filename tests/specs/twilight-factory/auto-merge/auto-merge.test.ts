import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// #32, stamped 2099, is opened after start; tf reconciles auto-merge on every refresh.
test('It turns on auto-merge for a pull request opened after start', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'auto-merge/opened', log: requests.log, env: { GH_TOKEN: 'gho_auto_merge', TF_POLL_MS: '50' } });
  const mutation = await requests.next(
    ({ method, url, body }) =>
      method === 'POST' && url.endsWith('/graphql') && String(body).includes('enablePullRequestAutoMerge') && String(body).includes('PR_node32'),
  );
  expect(JSON.parse(mutation.body as string).variables).toEqual({ pullRequestId: 'PR_node32', mergeMethod: 'MERGE' });
});

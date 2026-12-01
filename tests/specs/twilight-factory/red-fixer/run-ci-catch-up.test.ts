import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// #41 was opened in 2020, long before tf started, so no poll ever sees it open; it still closes the open red issue.
test('It labels run-ci a pull request that closed the red issue before tf started', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'red-fixer/fix-pr-before-start', log: requests.log, env: { GH_TOKEN: 'gho_fix_pr', TF_POLL_MS: '50' } });
  const label = await requests.next(({ method, url }) => method === 'POST' && url.includes('/issues/41/labels'));
  expect(JSON.parse(label.body as string)).toEqual({ labels: ['run-ci'] });
});

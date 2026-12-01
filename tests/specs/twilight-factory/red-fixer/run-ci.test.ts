import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// "Main is green" blocks every pull request while main is red, except one labeled run-ci.
// The first poll after start fires nothing; a pull request stamped 2099 counts as opened on the next one.
test('It labels run-ci a pull request that closes the open red issue', async ({ terminal }) => {
  const requests = await proxyRequests();
  startTf(terminal, { fixture: 'red-fixer/fix-pr', log: requests.log, env: { GH_TOKEN: 'gho_fix_pr', TF_POLL_MS: '50' } });
  const label = await requests.next(({ method, url }) => method === 'POST' && url.includes('/issues/41/labels'));
  expect(JSON.parse(label.body as string)).toEqual({ labels: ['run-ci'] });
});

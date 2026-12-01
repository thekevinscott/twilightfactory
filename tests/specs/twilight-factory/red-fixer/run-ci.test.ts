import { expect, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

// "Main is green" blocks every pull request while main is red, except one labeled run-ci.
// The first poll after start fires nothing; a pull request stamped 2099 counts as opened on the next one.
test('It labels run-ci a pull request that closes the open red issue', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'red-fixer/fix-pr', log: requests.log, env: { GH_TOKEN: 'gho_fix_pr', TF_POLL_MS: '50' } });
  const label = await requests.next(({ method, url }) => method === 'POST' && url.includes('/issues/41/labels'));
  expect(JSON.parse(label.body as string)).toEqual({ labels: ['run-ci'] });
});

// #42 opens beside #41 and closes no issue; GitHub answers each pull request's closing issues by its number.
test('It does not label run-ci a pull request that closes no red issue', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'red-fixer/fix-pr-and-other', log: requests.log, env: { GH_TOKEN: 'gho_fix_pr', TF_POLL_MS: '50' } });
  const isClosing = (number: number) => ({ url, body }: { url: string; body: string }) =>
    url.endsWith('/graphql') && body.includes('ClosingIssues') && JSON.parse(body).variables.number === number;
  await requests.next(isClosing(42));
  await requests.next(({ method, url }) => method === 'POST' && url.includes('/issues/41/labels'));
  const seen = requestLog(requests.log).length;
  await vi.waitFor(() => {
    if (requestLog(requests.log).slice(seen).every(({ url }) => !url.includes('/pulls'))) { throw new Error('no poll since'); }
  });
  expect(requestLog(requests.log).filter(({ url }) => url.includes('/issues/42/labels'))).toEqual([]);
});

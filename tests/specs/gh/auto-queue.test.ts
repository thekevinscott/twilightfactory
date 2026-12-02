import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';

const repo = 'thekevinscott/twilightfactory';

// Epic #120's sub-issues are #119 (closed), #122 and #121, in that order. #130 says "Depends on #95"; #129 depends on closed #77.
// #125 is a red issue, which the fixer works; #126 is labeled later, #127 icebox; #128 is a pull request.
const queue = async (skip: string[]) => {
  const session = proxySession('gh/auto-queue');
  const value = await gh.autoQueue(gh.client('gho_auto', { request: { fetch: session.fetch } }), repo, skip);
  return { value, urls: session.requests.map(({ url }) => url) };
};

test('Auto mode queues open issues oldest first, without epics, pull requests, red issues or skipped labels', async () => {
  const { value } = await queue(['icebox', 'later']);
  expect(value.ready).toEqual([90, 95, 122, 129]);
});

test('Auto mode skips only the labels it is given', async () => {
  const { value } = await queue(['icebox']);
  expect(value.ready).toEqual([90, 95, 122, 126, 129]);
});

test('A sub-issue waits on the open sub-issue before it, and an issue waits on an open issue it depends on', async () => {
  const { value } = await queue(['icebox', 'later']);
  expect(value.waiting).toEqual([
    { number: 121, on: [122] },
    { number: 130, on: [95] },
  ]);
});

test('Auto mode reads the open issues and the sub-issues of each epic', async () => {
  const { urls } = await queue(['icebox']);
  expect(urls.toSorted()).toEqual([
    `https://api.github.com/repos/${repo}/issues/120/sub_issues?per_page=100`,
    `https://api.github.com/repos/${repo}/issues?state=open&per_page=100`,
  ]);
});

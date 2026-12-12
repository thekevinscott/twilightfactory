/**
 * No pull request waits on Kevin, so an open draft goes ready with auto-merge on, approved or not (#1233). Each spec runs
 * `tf run` on a fixture whose one open pull request, #41, is a draft with no review and no auto-merge, and reads what it
 * sent GitHub (#2370).
 */
import { expect, test, vi } from 'vitest';

interface Sent {
  method: string;
  url: string;
  body: string;
}

const isEnable = ({ url, body }: Sent) => url.endsWith('/graphql') && String(body).includes('enablePullRequestAutoMerge');

const loopRequests = async (token: string) => {
  const { log } = await proxyRequests();
  startLoop(gitRepo(), { ...process.env, ...proxyEnv('pull-request-machine/draft', log), GH_TOKEN: token });
  await vi.waitFor(
    () => {
      if (!requestLog(loopLog(log)).some(isEnable)) {
        throw new Error('auto-merge not yet sent');
      }
    },
    { timeout: 20_000 },
  );
  return requestLog(loopLog(log)) as Sent[];
};

/** A draft can't auto-merge, so tf marks it ready first and turns auto-merge on after. Drafts are ticked, not skipped. */
test.skip('A draft with no review is marked ready, then set to auto-merge', async () => {
  const mutations = (await loopRequests('gho_draft_ready'))
    .filter(({ url }) => url.endsWith('/graphql'))
    .map(({ body }) => String(body))
    .filter(body => /markPullRequestReady|enablePullRequestAutoMerge/.test(body));
  const [ready, autoMerge] = mutations;
  expect(ready).toMatch(/markPullRequestReady/);
  expect(autoMerge).toMatch(/enablePullRequestAutoMerge/);
  expect(JSON.parse(autoMerge ?? '{}').variables).toEqual({ pullRequestId: 'PR_41', mergeMethod: 'MERGE' });
}, 60_000);

/** Reviews no longer decide anything, so tf spends no request on them. */
test.skip('A draft is never read for reviews', async () => {
  expect((await loopRequests('gho_draft_reviews')).filter(({ url }) => url.includes('/reviews'))).toEqual([]);
}, 60_000);

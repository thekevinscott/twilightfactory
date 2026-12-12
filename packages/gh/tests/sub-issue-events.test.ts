/** Specs for sub_issues events, which the issue machine uses to close an epic once all its sub-issues have closed (#793). */
import { Webhooks } from '@octokit/webhooks';
import { expect, test, vi } from 'vitest';
import type * as gh from '../src/index.js';
import { issue, now, setup } from './fake-repo.js';

const secret = 'shh';

const sleep = (ms: number) =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

const described = (seen: gh.GitHubEvent[]) =>
  seen.map(({ type, data }) => {
    const { parent, sub, subIssues } = data as gh.SubIssueChange;
    return `${type} ${parent}/${sub} ${subIssues.open}/${subIssues.total}`;
  });

/** A restarted tf has no memory, so the first poll replays each epic's sub-issues with the epic's open and total counts. */
test.skip("the first poll fires each sub-issue of an open epic as added, with the epic's counts", async () => {
  const { hub, state, requested } = setup();
  state.issues = [issue(1), issue(2), issue(3, { state: 'closed', closed_at: now() }), issue(4)];
  state.subIssues.set(1, [2, 3]);
  const seen: gh.GitHubEvent[] = [];
  hub.on('sub_issues', event => void seen.push(event));
  await requested(2);
  await hub.stop();
  expect(described(seen)).toEqual(['sub_issues.sub_issue_added 1/2 1/2', 'sub_issues.sub_issue_added 1/3 1/2']);
});

// Octokit spaces GraphQL calls, as writes, a second apart, so a test that reads sub-issues twice waits that long.
const graphqlGap = { timeout: 3000 };

const watching = async (subIssues: number[]) => {
  const { hub, state, requested } = setup();
  state.issues = [issue(1), issue(2), issue(3)];
  state.subIssues.set(1, subIssues);
  const seen: gh.GitHubEvent[] = [];
  hub.on('sub_issues', event => void seen.push(event));
  await requested(subIssues.length > 0 ? 2 : 1);
  seen.length = 0;
  return { hub, state, seen };
};

/** The counts carried by the event are those after the change, so the machine needs no second read. */
test.skip("adding a sub-issue fires added, with the epic's counts after it", async () => {
  const { hub, state, seen } = await watching([]);
  const at = now();
  state.issues = [issue(1), issue(2), issue(3, { updated_at: at })];
  state.subIssues.set(1, [3]);
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  await hub.stop();
  expect(described(seen)).toEqual(['sub_issues.sub_issue_added 1/3 1/1']);
});

/** Closing every sub-issue brings the epic's open count to zero, which is what closes the epic. */
test.skip("closing and reopening a sub-issue fire, so the epic's open count reaches zero", async () => {
  const { hub, state, seen } = await watching([2, 3]);
  const closing = now();
  state.issues = [
    issue(1),
    issue(2, { state: 'closed', closed_at: closing, updated_at: closing }),
    issue(3, { state: 'closed', closed_at: closing, updated_at: closing }),
  ];
  await vi.waitFor(() => expect(seen).toHaveLength(2), graphqlGap);
  await sleep(5);
  const reopening = now();
  state.issues = [issue(1), issue(2, { state: 'closed', closed_at: closing, updated_at: closing }), issue(3, { updated_at: reopening })];
  await vi.waitFor(() => expect(seen).toHaveLength(3), graphqlGap);
  await hub.stop();
  expect(described(seen)).toEqual(['sub_issues.sub_issue_closed 1/2 0/2', 'sub_issues.sub_issue_closed 1/3 0/2', 'sub_issues.sub_issue_reopened 1/3 1/2']);
}, 10_000);

/** A removed sub-issue no longer lists its epic, so the event names the epic it was last seen under. */
test.skip('removing a sub-issue fires removed, from the epic it was last seen under', async () => {
  const { hub, state, seen } = await watching([2, 3]);
  const at = now();
  state.issues = [issue(1), issue(2), issue(3, { updated_at: at })];
  state.subIssues.set(1, [2]);
  await vi.waitFor(() => expect(seen).toHaveLength(1), graphqlGap);
  await hub.stop();
  expect(described(seen)).toEqual(['sub_issues.sub_issue_removed 1/3 1/1']);
});

/** Comments and sub-issues ride one query per poll, to save rate limit. */
test.skip('comments and sub-issues of one poll share one GraphQL query', async () => {
  const { hub, state, requests, requested } = setup();
  state.issues = [issue(1), issue(2)];
  hub.on('sub_issues', () => undefined);
  hub.on('issue_comment', () => undefined);
  await requested(2);
  const before = requests.filter(({ url }) => url.endsWith('/graphql')).length;
  const at = now();
  state.comments.set(1, [{ databaseId: 9, body: 'hi', url: 'u', createdAt: at, author: { login: 'someone' } }]);
  state.issues = [issue(1, { comments: 1, updated_at: at }), issue(2, { updated_at: at })];
  state.subIssues.set(1, [2]);
  await requested(2);
  await hub.stop();
  expect(requests.filter(({ url }) => url.endsWith('/graphql')).length - before).toBe(1);
});

/** An epic on a quiet repo must poll for free, with every read a 304. */
test.skip('an unchanged repo with an epic costs zero rate-limited calls per poll', async () => {
  const { hub, state, requests } = setup();
  state.issues = [issue(1), issue(2), issue(3, { state: 'closed', closed_at: now() })];
  state.subIssues.set(1, [2, 3]);
  hub.on('sub_issues', () => undefined);
  await sleep(100);
  await hub.idle();
  const settled = requests.length;
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(settled + 10));
  await hub.stop();
  expect(requests.slice(settled).filter(({ status }) => status !== 304)).toEqual([]);
});

/** A webhook and the poll that sees the same change must fire once, or the epic check would run twice. */
test.skip('a sub_issues webhook and the poll that follows it fire once', async () => {
  const { hub, state, requested } = setup({ secret });
  state.issues = [issue(1), issue(2)];
  const seen: gh.GitHubEvent[] = [];
  hub.on('sub_issues', event => void seen.push(event));
  await requested(2);
  const at = now();
  const payload = JSON.stringify({
    action: 'sub_issue_added',
    parent_issue_id: 1001,
    parent_issue: { ...issue(1), sub_issues_summary: { total: 1, completed: 0, percent_completed: 0 } },
    sub_issue_id: 1002,
    sub_issue: issue(2, { updated_at: at }),
    repository: { full_name: 'owner/name' },
  });
  await hub.receive({ id: 's-1', name: 'sub_issues', payload, signature: await new Webhooks({ secret }).sign(payload) });
  state.subIssues.set(1, [2]);
  state.issues = [issue(1), issue(2, { updated_at: at })];
  await requested(2);
  await hub.stop();
  expect(seen.map(({ via }) => via)).toEqual(['webhook']);
  expect(described(seen)).toEqual(['sub_issues.sub_issue_added 1/2 1/1']);
});

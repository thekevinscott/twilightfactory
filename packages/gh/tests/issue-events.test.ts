/** Specs for issue, comment and workflow run events, fed by cheap polls and webhooks, which the issue machine runs on (#784). */
import { Webhooks } from '@octokit/webhooks';
import { expect, test, vi } from 'vitest';
import type * as gh from '../src/index.js';
import { issue, now, run, setup } from './fake-repo.js';

const secret = 'shh';
const longAgoClosed = '2020-01-02T00:00:00Z';

const comment = (id: number, body: string) => ({
  databaseId: id,
  body,
  url: `https://github.com/owner/name/issues/1#issuecomment-${id}`,
  createdAt: now(),
  author: { login: 'someone' },
});

const types = (seen: gh.GitHubEvent[]) =>
  seen.map(({ type, data }) => `${type} ${(data as { number?: number; id?: number }).number ?? (data as { id: number }).id}`);

/** A restarted tf has no memory, so its first poll replays every open issue as current state. */
test.skip('the first poll fires each open issue, as a restart re-emits current state', async () => {
  const { hub, state, requested } = setup();
  state.issues = [issue(1), issue(2, { state: 'closed', closed_at: '2020-01-02T00:00:00Z' }), issue(3, { pull_request: { url: 'pulls/3' } })];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested();
  await hub.stop();
  expect(types(seen)).toEqual(['issues.opened 1']);
});

/** Each change to an issue fires its own action, so the issue machine can react to labels and closes. */
test.skip('issues fire opened, closed, reopened, edited, labeled and unlabeled', async () => {
  const { hub, state, requested } = setup();
  state.issues = [issue(1), issue(2, { labels: [{ name: 'bug' }] }), issue(3, { state: 'closed', closed_at: longAgoClosed })];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested(2);
  seen.length = 0;
  const at = now();
  state.issues = [
    issue(1, { state: 'closed', closed_at: at, updated_at: at }),
    issue(2, { labels: [{ name: 'red' }], title: 'renamed', updated_at: at }),
    issue(3, { updated_at: at }),
    issue(4, { created_at: at, updated_at: at }),
  ];
  await vi.waitFor(() => expect(seen).toHaveLength(6));
  await hub.stop();
  expect(types(seen).toSorted()).toEqual([
    'issues.closed 1',
    'issues.edited 2',
    'issues.labeled 2',
    'issues.opened 4',
    'issues.reopened 3',
    'issues.unlabeled 2',
  ]);
  expect(seen.find(({ type }) => type === 'issues.labeled')?.data).toMatchObject({ number: 2, label: 'red', labels: ['red'] });
});

/** New comments come from one GraphQL query for all issues, not one read per issue. */
test.skip('a new comment fires issue_comment.created from one GraphQL query', async () => {
  const { hub, state, requests, requested } = setup();
  state.issues = [issue(1, { comments: 1 }), issue(2, { pull_request: { url: 'pulls/2' } })];
  state.comments.set(1, [comment(100, 'old')]);
  const seen: gh.GitHubEvent[] = [];
  hub.on('issue_comment.created', event => void seen.push(event));
  await requested(2);
  const at = now();
  state.comments.set(1, [comment(100, 'old'), comment(101, 'new on the issue')]);
  state.comments.set(2, [comment(200, 'new on the pull request')]);
  state.issues = [issue(1, { comments: 2, updated_at: at }), issue(2, { comments: 1, updated_at: at, pull_request: { url: 'pulls/2' } })];
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  await hub.stop();
  expect(seen.map(({ data }) => data)).toEqual([
    expect.objectContaining({ issue: 1, id: 101, body: 'new on the issue', author: 'someone' }),
    expect.objectContaining({ issue: 2, id: 200, body: 'new on the pull request' }),
  ]);
  expect(requests.filter(({ url }) => url.endsWith('/graphql'))).toHaveLength(1);
});

/** Runs on main fire as they move, so the system machine sees a run start and finish. */
test.skip('workflow runs on main fire requested, in_progress and completed', async () => {
  const { hub, state, requested } = setup();
  state.runs = [run(10)];
  const seen: gh.GitHubEvent[] = [];
  hub.on('workflow_run', event => void seen.push(event));
  await requested();
  state.runs = [run(11, { status: 'queued', conclusion: null }), run(10)];
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  state.runs = [run(11, { status: 'in_progress', conclusion: null }), run(10)];
  await vi.waitFor(() => expect(seen).toHaveLength(3));
  state.runs = [run(11, { conclusion: 'failure' }), run(10)];
  await vi.waitFor(() => expect(seen).toHaveLength(4));
  await hub.stop();
  expect(types(seen)).toEqual(['workflow_run.completed 10', 'workflow_run.requested 11', 'workflow_run.in_progress 11', 'workflow_run.completed 11']);
  expect(seen.at(-1)?.data).toMatchObject({ id: 11, status: 'completed', conclusion: 'failure' });
});

/** A webhook and the poll that sees the same change must fire once, or tf would act twice. */
test.skip('a webhook and the poll that follows it fire once', async () => {
  const { hub, state, requested } = setup({ secret });
  const seen: gh.GitHubEvent[] = [];
  hub.on('issue_comment.created', event => void seen.push(event));
  state.issues = [issue(1)];
  await requested(2);
  const at = now();
  const added = comment(300, 'hello');
  const payload = JSON.stringify({
    action: 'created',
    issue: { ...issue(1, { comments: 1, updated_at: at }) },
    comment: { id: 300, body: 'hello', html_url: added.url, created_at: added.createdAt, user: { login: 'someone' } },
    repository: { full_name: 'owner/name' },
  });
  await hub.receive({ id: 'c-300', name: 'issue_comment', payload, signature: await new Webhooks({ secret }).sign(payload) });
  state.comments.set(1, [added]);
  state.issues = [issue(1, { comments: 1, updated_at: at })];
  await requested(2);
  await hub.stop();
  expect(seen.map(({ via, data }) => [via, (data as { id: number }).id])).toEqual([['webhook', 300]]);
});

/** An issue blocked by an open issue can't be worked, so its events carry how many open issues block it, and a new blocked-by link fires as an edit (#1463). */
test.skip('issues carry how many open issues block them, and a change in that fires edited', async () => {
  const { hub, state, requested } = setup();
  state.issues = [issue(1), issue(2, { issue_dependencies_summary: { blocked_by: 1, total_blocked_by: 2, blocking: 0, total_blocking: 0 } })];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested(2);
  // The first poll lists the open issues newest first, as GitHub does, so the check goes by number.
  expect(Object.fromEntries(seen.map(({ data }) => [(data as gh.Issue).number, (data as gh.Issue).blockedBy]))).toEqual({ 1: 0, 2: 1 });
  seen.length = 0;
  const at = now();
  state.issues = [issue(1, { updated_at: at, issue_dependencies_summary: { blocked_by: 1, total_blocked_by: 1, blocking: 0, total_blocking: 0 } }), issue(2)];
  // Issue 2 lost its blocker, which the list since the cursor shows too. Issue 1's blockers cost a second query, a second after the first.
  await vi.waitFor(() => expect(seen).toHaveLength(2), { timeout: 5000 });
  await hub.stop();
  expect(seen.map(({ type, data }) => [type, (data as gh.Issue).number, (data as gh.Issue).blockedBy]).toSorted()).toEqual([
    ['issues.edited', 1, 1],
    ['issues.edited', 2, 0],
  ]);
});

/**
 * GitHub doesn't touch a blocked issue when its blocker closes, so the list since the last poll never shows it. The blocker's close re-reads the issues
 * it may have blocked (#1581).
 */
test.skip('a blocker closing fires edited on the issue it blocked, though that issue was not updated', async () => {
  const { hub, state, requested } = setup();
  const blocked = { blocked_by: 1, total_blocked_by: 1, blocking: 0, total_blocking: 0 };
  // The cursor starts at the blocker's update, so the blocked issue, updated long ago, drops out of later lists.
  state.issues = [issue(1, { updated_at: now() }), issue(2, { issue_dependencies_summary: blocked })];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested(2);
  seen.length = 0;
  const at = new Date(Date.now() + 1000).toISOString();
  state.issues = [issue(1, { state: 'closed', closed_at: at, updated_at: at }), issue(2, { issue_dependencies_summary: { ...blocked, blocked_by: 0 } })];
  await vi.waitFor(() => expect(seen.some(({ type }) => type === 'issues.closed')).toBe(true));
  await requested(2);
  await hub.stop();
  expect(types(seen)).toEqual(['issues.closed 1', 'issues.edited 2']);
  expect(seen[1]?.data).toMatchObject({ blockedBy: 0 });
});

/** A blocked issue deleted after it was seen answers 410 when a close re-reads it. Each later close must still fire (#1616). */
test.skip('a deleted blocked issue does not swallow later closes', async () => {
  const { hub, state, requested } = setup({ onError: () => undefined });
  const blocked = { blocked_by: 1, total_blocked_by: 1, blocking: 0, total_blocking: 0 };
  state.issues = [issue(1, { updated_at: now() }), issue(2, { issue_dependencies_summary: blocked }), issue(3, { updated_at: now() })];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested(2);
  seen.length = 0;
  state.gone.add(2);
  const at = new Date(Date.now() + 1000).toISOString();
  state.issues = [issue(1, { state: 'closed', closed_at: at, updated_at: at }), issue(3, { updated_at: now() })];
  await vi.waitFor(() => expect(types(seen)).toEqual(['issues.closed 1']));
  const later = new Date(Date.now() + 2000).toISOString();
  state.issues = [issue(1, { state: 'closed', closed_at: at, updated_at: at }), issue(3, { state: 'closed', closed_at: later, updated_at: later })];
  await vi.waitFor(() => expect(types(seen)).toEqual(['issues.closed 1', 'issues.closed 3']));
  await hub.stop();
});

/**
 * GitHub doesn't touch an issue when it gains a blocked-by link, and links often follow an issue's filing by seconds, after tf has seen it open and
 * unblocked (#1741).
 */
test.skip('a new issue that gains a blocked-by link fires edited, though GitHub did not update it', async () => {
  const { hub, state, requested } = setup();
  const filed = new Date(Date.now() - 1000).toISOString();
  // The cursor starts at issue 2's update, so issue 1 drops out of later lists.
  state.issues = [issue(1, { created_at: filed, updated_at: filed }), issue(2, { updated_at: now() })];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested();
  seen.length = 0;
  state.issues = [
    issue(1, { created_at: filed, updated_at: filed, issue_dependencies_summary: { blocked_by: 1, total_blocked_by: 1, blocking: 0, total_blocking: 0 } }),
    issue(2, { updated_at: now() }),
  ];
  await requested(4);
  await hub.stop();
  expect(seen.map(({ type, data }) => [type, (data as gh.Issue).number, (data as gh.Issue).blockedBy])).toEqual([['issues.edited', 1, 1]]);
});

/**
 * An issue can be blocked, unblocked and blocked again with its title and body unchanged, so each move carries content an earlier edit already
 * carried. Each move must still fire, or tf keeps the issue blocked after its last blocker closes, or unblocked after it gains one (#2168, #2167).
 */
test.skip('an issue blocked and unblocked twice fires edited on every move', async () => {
  const { hub, state, requested } = setup();
  const filed = new Date(Date.now() - 1000).toISOString();
  const blockedBy = (count: number) => ({ blocked_by: count, total_blocked_by: 1, blocking: 0, total_blocking: 0 });
  // The cursor starts at issue 2's update, so issue 1 drops out of later lists.
  state.issues = [issue(1, { created_at: filed, updated_at: filed }), issue(2, { updated_at: now() })];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested();
  seen.length = 0;
  for (const count of [1, 0, 1, 0]) {
    const before = seen.length;
    state.issues = [issue(1, { created_at: filed, updated_at: filed, issue_dependencies_summary: blockedBy(count) }), issue(2, { updated_at: filed })];
    await requested(4);
    if (seen.length === before) {
      break;
    }
  }
  await hub.stop();
  expect(seen.map(({ type, data }) => [type, (data as gh.Issue).number, (data as gh.Issue).blockedBy])).toEqual([
    ['issues.edited', 1, 1],
    ['issues.edited', 1, 0],
    ['issues.edited', 1, 1],
    ['issues.edited', 1, 0],
  ]);
});

/** The blocked-by check is one request per poll, never one per issue, so many new issues don't drain the rate limit (#1747). */
test.skip('one poll makes at most one blocked-by request, however many new issues are open', async () => {
  const { hub, state, requests } = setup();
  const filed = new Date(Date.now() - 10 * 60_000).toISOString();
  // Issue 6's update sets the cursor, so the five filed earlier drop out of later lists.
  state.issues = [...[1, 2, 3, 4, 5].map(number => issue(number, { created_at: filed, updated_at: filed })), issue(6, { updated_at: now() })];
  hub.on('issues', () => undefined);
  const lists = () => requests.flatMap(({ url }, index) => (/\/issues\?/.test(url) ? [index] : []));
  await vi.waitFor(() => expect(lists().length).toBeGreaterThanOrEqual(3));
  await hub.stop();
  const [, start, end] = lists();
  const blockedBy = requests.slice(start, end).filter(({ url }) => /\/issues\/\d+$/.test(url) || url.endsWith('/graphql'));
  expect(blockedBy.length).toBeLessThanOrEqual(1);
});

/**
 * The pane nests a blocked issue under its blocker, so it needs the numbers of an issue's open blockers, not only their count. The
 * issue events carry them, read for every blocked issue in one GraphQL query per poll, never one request per issue (#2183).
 */
test.skip('issue events name their open blockers, read in one query per poll', async () => {
  const { hub, state, requests, requested } = setup();
  const blockedBy = (count: number) => ({ blocked_by: count, total_blocked_by: count + 1, blocking: 0, total_blocking: 0 });
  const filed = new Date(Date.now() - 1000).toISOString();
  state.issues = [
    issue(1, { created_at: filed, updated_at: filed }),
    issue(2, { created_at: filed, updated_at: filed, issue_dependencies_summary: blockedBy(1) }),
    issue(3, { created_at: filed, updated_at: filed, issue_dependencies_summary: blockedBy(1) }),
    issue(4, { state: 'closed', closed_at: longAgoClosed }),
    issue(5, { updated_at: now() }),
  ];
  state.blockers.set(2, [1, 4]);
  state.blockers.set(3, [1]);
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested(2);
  const blockers = () => Object.fromEntries(seen.map(({ data }) => [(data as gh.Issue).number, (data as gh.Issue).blockers]));
  expect(blockers()).toEqual({ 1: [], 2: [1], 3: [1], 5: [] });
  seen.length = 0;
  state.blockers.set(1, [5]);
  state.issues[0] = issue(1, { created_at: filed, updated_at: filed, issue_dependencies_summary: blockedBy(1) });
  // The client leaves a second between GraphQL queries.
  await vi.waitFor(() => expect(seen).toHaveLength(1), { timeout: 5000 });
  await hub.stop();
  expect(blockers()).toEqual({ 1: [5] });
  expect(requests.filter(({ url }) => url.includes('/dependencies/'))).toEqual([]);
  expect(requests.filter(({ url }) => url.endsWith('/graphql'))).toHaveLength(2);
});

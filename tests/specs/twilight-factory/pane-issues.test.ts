/** The open and recently closed issues the pane lists, read from GitHub in one request each (#1158). */
import { expect, test } from 'vitest';
import * as gh from 'twilight-gh';
import { closedIssues, type IssueStatus, paneIssues } from '../../../packages/twilight-factory/src/pane-issues.ts';

const repo = 'owner/name';
const api = 'https://api.github.com';

const apiIssue = (number: number, closed_at: string | null = null, pull = false) => ({
  number,
  title: `title ${number}`,
  html_url: `https://github.com/${repo}/issues/${number}`,
  state: closed_at === null ? 'open' : 'closed',
  closed_at,
  labels: [] as unknown[],
  ...(pull ? { pull_request: { url: `${api}/repos/${repo}/pulls/${number}` } } : {}),
});
const statusOf = (number: number, state: IssueStatus['state']): IssueStatus => ({
  number,
  title: `title ${number}`,
  url: `https://github.com/${repo}/issues/${number}`,
  state,
});

// Answers by the `state` query parameter.
const fakeIssues = (open: unknown[], closed: unknown[]) => {
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    const body = new URL(url).searchParams.get('state') === 'open' ? open : closed;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { github: gh.client('token', { request: { fetch } }), requests };
};

const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}T00:00:00Z`;
const iced = (issue: ReturnType<typeof apiIssue>, label: unknown = { name: 'icebox' }) => ({
  ...issue,
  labels: [{ name: 'bug' }, label],
});

/** Pull requests come back from the issues endpoint too, and are left out. tf asks only for open issues, in one request. */
test('paneIssues lists every open issue and asks only for open ones', async () => {
  const { github, requests } = fakeIssues([apiIssue(1), apiIssue(2, null, true), apiIssue(3)], [apiIssue(10, day(10))]);
  expect(await paneIssues(github, repo)).toEqual([statusOf(1, 'open'), statusOf(3, 'open')]);
  expect(requests).toEqual([`${api}/repos/${repo}/issues?state=open&per_page=100`]);
});

/** Iceboxed issues are parked on purpose, so the pane hides them, whether the label comes as an object or a bare name. */
test('paneIssues leaves out issues labeled icebox', async () => {
  const open = [apiIssue(1), iced(apiIssue(2)), iced(apiIssue(3), 'icebox'), { ...apiIssue(4), labels: [{ name: 'bug' }] }];
  const { github } = fakeIssues(open, []);
  expect(await paneIssues(github, repo)).toEqual([statusOf(1, 'open'), statusOf(4, 'open')]);
});

/**
 * GitHub sorts by last update, which is not the order issues closed in. tf sorts by close time itself, so the pane shows the five
 * that closed last.
 */
test('closedIssues lists the 5 most recently closed, leaving out pull requests', async () => {
  // Sorted by last update, which is not the order they closed in. 11 and 16 are pull requests.
  const closed = [
    apiIssue(10, day(10)),
    apiIssue(11, day(20), true),
    apiIssue(12, day(12)),
    apiIssue(13, day(13)),
    apiIssue(14, day(1)),
    apiIssue(15, day(15)),
    apiIssue(16, day(16), true),
    apiIssue(17, day(9)),
  ];
  const { github, requests } = fakeIssues([apiIssue(1)], closed);
  expect(await closedIssues(github, repo)).toEqual([
    statusOf(15, 'closed'),
    statusOf(13, 'closed'),
    statusOf(12, 'closed'),
    statusOf(10, 'closed'),
    statusOf(17, 'closed'),
  ]);
  expect(requests).toEqual([`${api}/repos/${repo}/issues?state=closed&sort=updated&direction=desc&per_page=100`]);
});

/** An iceboxed issue doesn't take one of the five slots. */
test('closedIssues leaves out issues labeled icebox, and still lists 5', async () => {
  const closed = [
    apiIssue(10, day(10)),
    iced(apiIssue(11, day(20))),
    apiIssue(12, day(12)),
    apiIssue(13, day(13)),
    apiIssue(14, day(1)),
    apiIssue(15, day(15)),
  ];
  const { github } = fakeIssues([], closed);
  expect(await closedIssues(github, repo)).toEqual([
    statusOf(15, 'closed'),
    statusOf(13, 'closed'),
    statusOf(12, 'closed'),
    statusOf(10, 'closed'),
    statusOf(14, 'closed'),
  ]);
});

/** An empty repo gives empty lists rather than an error. */
test('paneIssues and closedIssues are empty when the repo has no issues', async () => {
  const { github } = fakeIssues([], []);
  expect(await paneIssues(github, repo)).toEqual([]);
  expect(await closedIssues(github, repo)).toEqual([]);
});

/** An epic shows its sub-issues beneath it with a done count, and they don't appear a second time at the top level. */
test('paneIssues nests sub-issues under their epic, with its progress, and drops them from the top level', async () => {
  const epic = { ...apiIssue(5), sub_issues_summary: { total: 2, completed: 1, percent_completed: 50 } };
  const open = [apiIssue(7), apiIssue(6), epic, apiIssue(1)];
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    const body = url.includes('/issues/5/sub_issues') ? [apiIssue(6), apiIssue(8, day(8))] : open;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  expect(await paneIssues(gh.client('token', { request: { fetch } }), repo)).toEqual([
    statusOf(7, 'open'),
    { ...statusOf(5, 'open'), progress: { done: 1, total: 2 }, subIssues: [statusOf(6, 'open'), statusOf(8, 'closed')] },
    statusOf(1, 'open'),
  ]);
  expect(requests).toEqual([`${api}/repos/${repo}/issues?state=open&per_page=100`, `${api}/repos/${repo}/issues/5/sub_issues?per_page=100`]);
});

/**
 * An issue blocked by an open issue waits by design, and its row in the pane says so with an emoji of its own, so it
 * no longer looks like one waiting for pickup (#2165). GitHub's blocked-by links are the source.
 */
import { describe, expect, test } from 'vitest';
import * as gh from 'twilight-gh';
import { BLOCKED, EMPTY, issueDot, issueEmoji } from '../../../packages/twilight-factory/mod/hooks/pane-look.ts';
import type { Issue } from '../../../packages/twilight-factory/mod/types/index.d.ts';
import { paneIssues } from '../../../packages/twilight-factory/src/pane-issues.ts';

const repo = 'owner/name';

const apiIssue = (number: number, blockedBy: number) => ({
  number,
  title: `title ${number}`,
  html_url: `https://github.com/${repo}/issues/${number}`,
  state: 'open',
  closed_at: null,
  labels: [] as unknown[],
  issue_dependencies_summary: { blocked_by: blockedBy, total_blocked_by: blockedBy + 1, blocking: 0, total_blocking: 0 },
});

const github = (body: unknown[]) =>
  gh.client('token', {
    request: { fetch: async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }) },
  });

const issue = (extra: Partial<Issue>): Issue => ({ number: 1, title: 'title 1', state: 'open', status: 'UNCLAIMED', ...extra });

/** The pane's rows carry whether an open issue still blocks each one. */
describe('A blocked issue in the pane', () => {
  /** GitHub counts only open blockers, so a closed blocker leaves the row unblocked. */
  test('paneIssues marks an issue an open issue blocks', async () => {
    const rows = await paneIssues(github([apiIssue(1, 1), apiIssue(2, 0)]), repo);
    expect(rows.map(({ number, blocked }) => ({ number, blocked }))).toEqual([
      { number: 1, blocked: true },
      { number: 2, blocked: undefined },
    ]);
  });

  /** The lead column shows the blocked emoji, beside the empty dot of an issue no agent has started. */
  test('Its row shows the blocked emoji', () => {
    expect(issueEmoji(issue({ blocked: true }))).toBe(BLOCKED);
    expect(issueDot(issue({ blocked: true }))).toBe(EMPTY);
    expect(issueEmoji(issue({}))).toBe('');
  });

  /** An agent at work or an open pull request says more than the blocker does, so those rows keep their icons. */
  test('Work on it wins over the blocker', () => {
    expect(issueEmoji(issue({ blocked: true, atWork: true }))).not.toBe(BLOCKED);
    expect(issueEmoji(issue({ blocked: true, status: 'PR' }))).toBe('🏷️');
  });
});

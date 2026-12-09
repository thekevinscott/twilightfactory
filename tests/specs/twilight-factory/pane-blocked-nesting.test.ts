/**
 * An issue an open issue blocks sits in the mod pane as a child row under its blocker, the way a sub-issue sits under
 * its epic, and goes back to its own place once nothing open blocks it (#2170). GitHub's blocked-by links are the
 * source, and the tree order lives in the shared pane look, so the browser copy of the pane lists the same rows.
 */
import { describe, expect, test } from 'vitest';
import * as gh from 'twilight-gh';
import { treeRows } from '../../../packages/twilight-factory/mod/hooks/pane-look.ts';
import type { Issue } from '../../../packages/twilight-factory/mod/types/index.d.ts';
import { paneIssues } from '../../../packages/twilight-factory/src/pane-issues.ts';

const repo = 'owner/name';
const api = 'https://api.github.com';

const issue = (number: number, blockedBy?: number[]): Issue => ({
  number,
  title: `title ${number}`,
  state: 'open',
  ...(blockedBy ? { blockedBy } : {}),
});

// Each row as `#N`, indented under the row it sits beneath.
const drawn = (issues: Issue[]) =>
  treeRows(issues, [], []).map(({ issue: shown, epic }) => (epic === undefined ? `#${shown.number}` : `  #${epic} > #${shown.number}`));

/** The tree order the terminal pane and its browser copy both draw. */
describe('A blocked issue in the pane', () => {
  /**
   * Kevin's example from 2026-12-09: each blocked issue sits under its blocker. One with several open blockers sits under
   * the lowest-numbered of them, a rule that holds still between ticks.
   */
  test('It sits under its blocker, the lowest-numbered when there are several', () => {
    const issues = [issue(2152, [2107]), issue(2149, [2104]), issue(2146, [2106, 2104]), issue(2109, [2106]), issue(2107), issue(2106), issue(2104)];
    expect(drawn(issues)).toEqual(['#2107', '  #2107 > #2152', '#2106', '  #2106 > #2109', '#2104', '  #2104 > #2149', '  #2104 > #2146']);
  });

  /** Once its blockers close, GitHub lists none open, and the issue goes back to its own place in the list. */
  test('It goes back to its own place once nothing open blocks it', () => {
    expect(drawn([issue(3, []), issue(2), issue(1)])).toEqual(['#3', '#2', '#1']);
  });

  /** A blocker the pane doesn't list at the top level, such as an iceboxed issue, leaves the blocked issue where it is. */
  test('It stays at the top level when its blocker is not listed', () => {
    expect(drawn([issue(3, [9]), issue(2)])).toEqual(['#3', '#2']);
  });

  /** A chain nests under the issue at its head, so a row never sits two levels deep; a cycle leaves both rows in place. */
  test('A chain nests under its head and a cycle stays flat', () => {
    expect(drawn([issue(3, [2]), issue(2, [1]), issue(1)])).toEqual(['#1', '  #1 > #3', '  #1 > #2']);
    expect(drawn([issue(2, [1]), issue(1, [2])])).toEqual(['#2', '#1']);
  });
});

const apiIssue = (number: number, closedAt: string | null = null, blockedBy = 0) => ({
  number,
  title: `title ${number}`,
  html_url: `https://github.com/${repo}/issues/${number}`,
  state: closedAt === null ? 'open' : 'closed',
  closed_at: closedAt,
  labels: [] as unknown[],
  ...(blockedBy > 0 ? { issue_dependencies_summary: { blocked_by: blockedBy, total_blocked_by: blockedBy + 1, blocking: 0, total_blocking: 0 } } : {}),
});

/** The loop reads which issues block each one from GitHub, and the pane gets their numbers. */
describe("The pane's issue list", () => {
  /** Only an issue GitHub counts as blocked costs a request, and only its open blockers are named. */
  test('It names the open blockers of each blocked issue', async () => {
    const requests: string[] = [];
    const fetch = async (url: string) => {
      requests.push(url);
      const body = url.includes('/issues/5/dependencies/blocked_by') ? [apiIssue(4), apiIssue(3, '2026-12-01T00:00:00Z')] : [apiIssue(5, null, 1), apiIssue(4)];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const issues = await paneIssues(gh.client('token', { request: { fetch } }), repo);
    expect(issues.map(({ number, blockedBy }) => ({ number, blockedBy }))).toEqual([
      { number: 5, blockedBy: [4] },
      { number: 4, blockedBy: undefined },
    ]);
    expect(requests).toEqual([`${api}/repos/${repo}/issues?state=open&per_page=100`, `${api}/repos/${repo}/issues/5/dependencies/blocked_by?per_page=100`]);
  });
});

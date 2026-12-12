/**
 * An issue a loop first reads as blocked hears when its blocker closes. #2144 and #2155 waited 30 minutes after #2123 closed 10 seconds before tf
 * restarted: the restarted loop read them as blocked, and nothing said otherwise until an event on the issues themselves (#2235).
 */
import { expect, test, vi } from 'vitest';
import type * as gh from '../src/index.js';
import { issue, now, setup } from './fake-repo.js';

const blockedBy = (count: number) => ({ issue_dependencies_summary: { blocked_by: count, total_blocked_by: count, blocking: 0, total_blocking: 0 } });

/**
 * A fresh hub, as after a restart, opens with the issue blocked. Its blocker then closes, which leaves the issue's own update time alone, and the
 * open list's count dropping to zero fires an edit that says so (#2235).
 */
test.skip('an issue first read as blocked fires edited when its blocker closes', async () => {
  const { hub, state, requested } = setup();
  state.issues = [issue(12, blockedBy(1)), issue(2, { updated_at: now() })];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested();
  expect(seen.find(({ data }) => (data as gh.Issue).number === 12)?.data).toMatchObject({ blockedBy: 1 });
  state.issues = [issue(12, blockedBy(0)), issue(2, { updated_at: now() })];
  await vi.waitFor(() =>
    expect(
      seen.filter(({ type, data }) => type === 'issues.edited' && (data as gh.Issue).number === 12).map(({ data }) => (data as gh.Issue).blockedBy),
    ).toEqual([0]),
  );
  await hub.stop();
});

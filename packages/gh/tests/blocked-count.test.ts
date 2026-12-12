/**
 * Specs for how many open issues block an issue, as tf's events report it. #2151, #2152, #2155 and #2156 each started a second agent while their
 * blocker was still open, because the events said nothing blocked them (#2162, #2167).
 */
import { expect, test, vi } from 'vitest';
import type * as gh from '../src/index.js';
import { issue, now, setup } from './fake-repo.js';

const blockedBy = (count: number) => ({ issue_dependencies_summary: { blocked_by: count, total_blocked_by: count, blocking: 0, total_blocking: 0 } });

const counts = (seen: gh.GitHubEvent[]) => seen.filter(({ type }) => type === 'issues.edited').map(({ data }) => (data as gh.Issue).blockedBy);

/**
 * An issue blocked, freed when its blocker closes, then blocked again by a new link reports each change. The second block reads the same as the
 * first, so an event keyed on what the issue looks like was dropped as one already sent, and tf never heard of it (#2167).
 */
test.skip('an issue blocked a second time fires edited again', async () => {
  const { hub, state, requested } = setup();
  // The cursor starts at issue 2's update, so issue 1, updated long ago, drops out of later lists, as a link leaves it.
  state.issues = [issue(1), issue(2, { updated_at: now() })];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested();
  state.issues = [issue(1, blockedBy(1)), issue(2, { updated_at: now() })];
  await vi.waitFor(() => expect(counts(seen)).toEqual([1]));
  state.issues = [issue(1, blockedBy(0)), issue(2, { updated_at: now() })];
  await vi.waitFor(() => expect(counts(seen)).toEqual([1, 0]));
  state.issues = [issue(1, blockedBy(1)), issue(2, { updated_at: now() })];
  await vi.waitFor(() => expect(counts(seen)).toEqual([1, 0, 1]), { timeout: 2000 });
  await hub.stop();
});

/**
 * Each poll reads two lists: what changed since the last poll, and the open issues, which is where a new link shows. When the first still reports an
 * issue unblocked after the second reported its link, the open list's count stands, so the issue is not reported unblocked while its blocker is open
 * (#2167).
 */
test.skip('a list since the last poll that lags the open list does not report a blocked issue unblocked', async () => {
  const { hub, state, requested } = setup();
  // Updated just now, so every poll's list since the cursor includes it.
  const at = now();
  state.issues = [issue(1, { updated_at: at })];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested();
  state.sinceBlockedBy = new Map([[1, 0]]);
  state.issues = [issue(1, { updated_at: at, ...blockedBy(1) })];
  await vi.waitFor(() => expect(counts(seen)).toEqual([1]));
  await requested(8);
  await hub.stop();
  expect(counts(seen)).toEqual([1]);
  expect(seen.at(-1)?.data).toMatchObject({ blockedBy: 1 });
});

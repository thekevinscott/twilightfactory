import { expect, test } from 'vitest';
import type * as gh from '../src/index.js';
import { issue, setup } from './fake-repo.js';

// #1695: #1587, labeled red and claim, closed when its PR merged. GitHub listed the merged PR, stamped a second later,
// before it listed the issue's close. The poll's cursor moved past the close, so tf never saw it, started an agent on
// the closed issue and never removed its worktree.
test("an issue's close that GitHub lists after a later update still fires issues.closed", async () => {
  const { hub, state, requested } = setup();
  const opened = new Date(Date.now() - 10_000).toISOString();
  const closedAt = new Date(Date.now() - 2000).toISOString();
  const mergedAt = new Date(Date.now() - 1000).toISOString();
  const fixer = issue(1, { labels: [{ name: 'claim' }, { name: 'red' }], created_at: opened, updated_at: opened });
  const pullRequest = issue(2, { created_at: opened, updated_at: opened, pull_request: { url: 'pulls/2' } });
  state.issues = [fixer, pullRequest];
  const seen: gh.GitHubEvent[] = [];
  hub.on('issues', event => void seen.push(event));
  await requested(2);

  state.issues = [fixer, { ...pullRequest, state: 'closed', closed_at: mergedAt, updated_at: mergedAt }];
  await requested(2);
  state.issues = [
    { ...fixer, state: 'closed', closed_at: closedAt, updated_at: closedAt },
    { ...pullRequest, state: 'closed', closed_at: mergedAt, updated_at: mergedAt },
  ];
  await requested(2);
  await hub.stop();

  expect(seen.map(({ type, data }) => `${type} ${(data as gh.Issue).number}`)).toEqual(['issues.opened 1', 'issues.closed 1']);
});

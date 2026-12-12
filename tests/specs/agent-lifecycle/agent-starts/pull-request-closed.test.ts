/**
 * Closing a pull request stops the agent working on it, since a closed pull request has no more work (#1836, #2377).
 * tf learns of the close from its local store of pull requests, not from a GitHub read on each tick (#3388).
 * tf's loop runs under a stand-in for Claude Code, which shows from outside which agents tf starts and stops.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { remoteBranch, standInAgents } from '../../../stand-in-agents.ts';

// tf's store copy of pull request #95, closed, as its loop writes it from GitHub's poll (#2694).
const storeClosed = (cwd: string) => {
  const dir = path.join(cwd, '.twilightfactory', 'pull-requests');
  mkdirSync(dir, { recursive: true });
  const record = {
    number: 95,
    title: 'Fix the widget',
    body: 'The widget no longer breaks on empty input.',
    url: 'https://github.com/thekevinscott/twilightfactory/pull/95',
    author: 'thekevinbot',
    head: 'fix-widget',
    base: 'main',
    headSha: 'sha95',
    state: 'closed',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-03T00:00:00Z',
    mergedAt: null,
    mergeCommit: null,
    fixes: [],
    comments: [],
  };
  writeFileSync(path.join(dir, '95.json'), `${JSON.stringify(record, null, 2)}\n`);
};

/**
 * Kevin's new comment on pull request #95 starts its agent. Then GitHub reports #95 closed and tf's store records it,
 * and tf stops that agent.
 */
test.skip('Closing a pull request stops the agent working on it', async () => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  remoteBranch(cwd, 'fix-widget');
  const agents = standInAgents(cwd, { ...proxyEnv('agent-starts/commented-pr', log), GH_TOKEN: 'gho_pr_closed' });
  await vi.waitFor(() => expect(agents.started.map(({ name }) => name)).toEqual(['pr #95']), { timeout: 20_000, interval: 200 });
  proxyEnv('agent-starts/closed-pr', log);
  storeClosed(cwd);
  await vi.waitFor(() => expect(agents.stopped).toContain('pr #95'), { timeout: 20_000, interval: 200 });
  expect(agents.running('pr #95')).toBe(false);
}, 60_000);

/**
 * Closing a pull request stops the agent working on it, since a closed pull request has no more work (#1836, #2377).
 * tf's loop runs under a stand-in for Claude Code, which shows from outside which agents tf starts and stops.
 */
import { expect, test, vi } from 'vitest';
import { remoteBranch, standInAgents } from '../../../stand-in-agents.ts';

/**
 * Kevin's new comment on pull request #95 starts its agent. Then GitHub reports #95 closed, and tf stops that agent.
 */
test('Closing a pull request stops the agent working on it', async () => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  remoteBranch(cwd, 'fix-widget');
  const agents = standInAgents(cwd, { ...proxyEnv('agent-starts/commented-pr', log), GH_TOKEN: 'gho_pr_closed' });
  await vi.waitFor(() => expect(agents.started.map(({ name }) => name)).toEqual(['pr #95']), { timeout: 20_000, interval: 200 });
  proxyEnv('agent-starts/closed-pr', log);
  await vi.waitFor(() => expect(agents.stopped).toContain('pr #95'), { timeout: 20_000, interval: 200 });
  expect(agents.running('pr #95')).toBe(false);
}, 60_000);

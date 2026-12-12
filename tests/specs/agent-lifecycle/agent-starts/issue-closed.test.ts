/**
 * Closing an issue stops the agent working on it, so no agent keeps spending turns on work nobody wants any more (#2377).
 * tf's loop runs under a stand-in for Claude Code, which shows from outside which agents tf starts and stops.
 */
import { expect, test, vi } from 'vitest';
import { standInAgents } from '../../../stand-in-agents.ts';

/**
 * #91 is open and labeled claim, so tf starts its agent with a task that names the issue. Then GitHub reports #91 closed,
 * and tf stops that agent.
 */
test.skip('Closing an issue stops the agent working on it', async () => {
  const { log } = await proxyRequests();
  const agents = standInAgents(gitRepo(), { ...proxyEnv('agent-starts/claimed-issue', log), GH_TOKEN: 'gho_issue_closed' });
  await vi.waitFor(() => expect(agents.started.map(({ name }) => name)).toEqual(['issue #91']), { timeout: 20_000, interval: 200 });
  expect(agents.started[0]?.task).toContain('https://github.com/thekevinscott/twilightfactory/issues/91');
  proxyEnv('agent-starts/closed-issue', log);
  await vi.waitFor(() => expect(agents.stopped).toContain('issue #91'), { timeout: 20_000, interval: 200 });
  expect(agents.running('issue #91')).toBe(false);
}, 60_000);

/**
 * A new comment on a pull request starts an agent on it, so review left on a pull request gets acted on without anyone
 * asking (#2377). tf's loop runs under a stand-in for Claude Code, which shows from outside which agents tf starts.
 */
import { expect, test, vi } from 'vitest';
import { remoteBranch, standInAgents } from '../../../stand-in-agents.ts';

/**
 * Pull request #95 from `fix-widget` has a comment from Kevin newer than its head commit, and tf has not acted on it
 * since. tf starts the pull request's agent in the branch's worktree, with a task that carries the comment.
 */
test.skip('A new comment on a pull request starts an agent on it', async () => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  remoteBranch(cwd, 'fix-widget');
  const agents = standInAgents(cwd, { ...proxyEnv('agent-starts/commented-pr', log), GH_TOKEN: 'gho_pr_comment' });
  await vi.waitFor(() => expect(agents.started.map(({ name }) => name)).toEqual(['pr #95']), { timeout: 20_000, interval: 200 });
  expect(agents.started[0]?.dir).toBe(`${cwd}/.worktrees/fix-widget`);
  expect(agents.started[0]?.task).toContain('Please also handle a null input.');
}, 60_000);

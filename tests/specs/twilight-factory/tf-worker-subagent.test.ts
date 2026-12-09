/**
 * A subagent started by a tf agent gets the same refusals, and runs no tests: only the fixer does (#1645). The hook is called
 * directly: a real nested spawn is unordered against the main session's own requests.
 */
import { expect, test } from 'vitest';
import { workerGuard } from '../../../packages/twilight-factory/mod/hooks/worker-guard.ts';

interface Agent {
  id: string;
  type: string;
  description: string;
  parentId?: string;
}
type Check = (
  $: { agent: { list: () => Promise<Agent[]> } },
  e: { agentId?: string; input: { command: string } },
  next: (e: unknown) => unknown,
) => Promise<unknown>;

const agents: Agent[] = [
  { id: 'a1', type: 'general-purpose', description: 'issue #91' },
  { id: 'a2', type: 'general-purpose', description: 'helper', parentId: 'a1' },
  { id: 'a3', type: 'Explore', description: 'look around', parentId: 'a2' },
  { id: 'b1', type: 'general-purpose', description: 'research' },
  { id: 'b2', type: 'general-purpose', description: 'helper', parentId: 'b1' },
];

const check = (agentId: string, command: string) => {
  let hook: Check | undefined;
  workerGuard(((_event: string, _match: unknown, fn: Check) => {
    hook = fn;
  }) as never);
  const $ = { agent: { list: async () => agents } };
  return hook?.($, { agentId, input: { command } }, () => ({ decision: 'allow' }));
};

/** The refusal follows the parent chain, so a subagent two levels down is held to the issue agent's rules. */
test.each(['a2', 'a3'])('A subagent %s of an issue agent may not run gh or git push', async id => {
  for (const command of ['gh pr list', 'git push origin issue-91']) {
    expect(await check(id, command)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('no gh and no git push') });
  }
});

/**
 * Subagents run specs on Actions with `tf test`, not on this box, which has run out of memory before. Any form of the test command
 * is refused.
 */
test.each(['just test', 'just test -t "It shows help"', 'pnpm vitest run', 'SUITE=budget just test'])(
  'A subagent of an issue agent may not run %s',
  async command => {
    expect(await check('a2', command)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('fixer') });
  },
);

/** The issue agent runs its one red spec locally, so the test refusal stops at its subagents. */
test('The issue agent itself still runs its spec', async () => {
  expect(await check('a1', 'just test -t "It shows help"')).toEqual({ decision: 'allow' });
});

/** Agents outside tf, such as the main session's own, keep gh and tests. */
test("A subagent of the main session's own agent runs gh and tests", async () => {
  expect(await check('b2', 'gh pr list')).toEqual({ decision: 'allow' });
  expect(await check('b2', 'just test')).toEqual({ decision: 'allow' });
});

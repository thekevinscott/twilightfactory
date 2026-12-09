/**
 * Worktree and branch names for issues. tf and the mod find an issue's agent and PR by its worktree, so every worktree for issue N is `issue-<N>` (#701).
 */
import { expect, test } from 'vitest';
import { issueBranch } from '../../../../packages/twilight-factory/src/agent-worktree.ts';
import { registerFlakeAuditor } from '../../../../packages/twilight-factory/src/flake-auditor.ts';

/** The one name tf derives for an issue's branch (#701). */
test('An issue worktree is on branch issue-<N>', () => {
  expect(issueBranch(12)).toBe('issue-12');
});

/** The auditor's prompt must say `issue-<issue>`, not `flake-<issue>`, so tf can match each fix's worktree to its issue (#701). */
test("The flake auditor names each fix's worktree after its issue", () => {
  let systemPrompt = '';
  const pi = {
    events: {
      emit: (_: string, request: { definition: { systemPrompt: string }; result?: unknown }) => {
        ({ systemPrompt } = request.definition);
        request.result = { ok: true, registration: { dispose: () => undefined } };
      },
      on: () => () => undefined,
    },
  } as unknown as Parameters<typeof registerFlakeAuditor>[0];
  registerFlakeAuditor(pi);
  expect(systemPrompt).toContain('git worktree add .worktrees/issue-<issue> -b issue-<issue> origin/main');
  expect(systemPrompt).not.toContain('flake-<issue>');
});

import { expect, test } from 'vitest';
import { issueBranch } from '../../../../packages/twilight-factory/src/agent-worktree.ts';
import { claudeCodeResolverTask } from '../../../../packages/twilight-factory/src/conflict-resolver.ts';
import { registerFlakeAuditor } from '../../../../packages/twilight-factory/src/flake-auditor.ts';

// #701: tf and the mod find an issue's agent and PR by its worktree, so every worktree for issue N is issue-<N>.

const conflicted = {
  number: 41,
  nodeId: 'PR_41',
  title: 'Fix the thing',
  url: 'https://github.com/o/r/pull/41',
  draft: false,
  author: 'thekevinbot',
  head: 'issue-12',
  base: 'main',
  headSha: 'sha41',
};

test('An issue worktree is on branch issue-<N>', () => {
  expect(issueBranch(12)).toBe('issue-12');
});

test("The Claude Code conflict resolver works in the pull request's issue worktree", () => {
  const task = claudeCodeResolverTask(conflicted);
  expect(task).toContain('.worktrees/issue-12');
  expect(task).not.toContain('conflict-41');
  expect(task).not.toContain('git worktree remove');
});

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

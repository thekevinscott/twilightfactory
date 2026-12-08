import { expect, test } from 'vitest';
import { workerGuard } from '../../../packages/twilight-factory/mod/hooks/worker-guard.ts';

// #1833: a tf agent commits through the pre-commit hook. It may not skip it with --no-verify, -n or LEFTHOOK=0,
// but a commit message or file content that only mentions those passes (#1256).

type Check = (
  $: { agent: { list: () => Promise<{ id: string; type: string; description: string }[]> } },
  e: { agentId?: string; input: { command: string } },
  next: (e: unknown) => unknown,
) => Promise<unknown>;

const check = (command: string) => {
  let hook: Check | undefined;
  workerGuard(((_event: string, _match: unknown, fn: Check) => {
    hook = fn;
  }) as never);
  const $ = { agent: { list: async () => [{ id: 'a1', type: 'general-purpose', description: 'issue #91' }] } };
  return hook?.($, { agentId: 'a1', input: { command } }, () => ({ decision: 'allow' }));
};

test.each([
  'git commit --no-verify -m "done"',
  'git commit -m "done" --no-verify',
  'git commit -n -m "done"',
  'git commit -anm "done"',
  'git -C sub commit -n -m "done"',
  'git add . && git commit --no-verify -m "done"',
  'LEFTHOOK=0 git commit -m "done"',
  'LEFTHOOK=false git commit -m "done"',
  'LEFTHOOK="0" git commit -m "done"',
  'export LEFTHOOK=0; git commit -m "done"',
  'env LEFTHOOK=false git commit -m "done"',
])('A tf agent may not skip the pre-commit hook with %s', async command => {
  expect(await check(command)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('pre-commit hook') });
});

test.each([
  'git commit -m "Deny git commit --no-verify and -n"',
  // biome-ignore lint/security/noSecrets: a commit message that names the variable, not a secret.
  "git commit -m 'Deny LEFTHOOK=0 and LEFTHOOK=false'",
  'git commit -F - <<EOF\nDeny git commit --no-verify and LEFTHOOK=0\nEOF',
  'echo "LEFTHOOK=0 skips the hook" > notes.txt',
  'grep -rn -- "--no-verify" AGENTS.md',
  'git log -n 3',
  'git commit -m "done"',
])('A tf agent may run %s', async command => {
  expect(await check(command)).toEqual({ decision: 'allow' });
});

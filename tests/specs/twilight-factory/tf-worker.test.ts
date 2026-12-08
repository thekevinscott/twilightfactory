import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// #805: the tf-worker agent type holds the machine's contract, and its Bash hook refuses gh and git push.

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const run = (command: string) =>
  spawnSync('node', [guard], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });

test.each([
  'gh issue view 12',
  'gh pr create --fill',
  'cd sub && gh api repos',
  'git push origin issue-12',
  'git -C . push',
  'GIT_SSH_COMMAND=x git push',
])('The guard refuses %s', command => {
  const { status, stderr } = run(command);
  expect(status).toBe(2);
  expect(stderr).toContain('comment.md');
});

test.each(['git commit -m "push the fix"', 'git status', 'just lint', 'grep -r ghost .'])('The guard lets %s through', command => {
  expect(run(command).status).toBe(0);
});

// #1642: an agent may start subagents of its own, so the coding tools include Agent.
test('The agent type runs the guard on Bash and keeps to the coding tools', () => {
  const agent = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  const [, frontmatter = '', brief = ''] = agent.split(/^---$/m);
  expect(frontmatter).toMatch(/^name: tf-worker$/m);
  expect(frontmatter).toMatch(/^tools: Read, Edit, Write, Glob, Grep, Bash, Agent$/m);
  expect(frontmatter).toContain('tf-worker-guard.mjs');
  expect(brief).toContain('comment.md');
  expect(brief).toMatch(/never push/i);
});

// #1207: no pull request waits on Kevin, so the brief never asks for an approval line or a draft.
test("The brief never asks the agent to wait on Kevin's approval", () => {
  const brief = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  expect(brief).not.toContain("Needs Kevin's approval");
  expect(brief).not.toMatch(/draft/i);
});

// #1642: an agent splits independent work across its own subagents, which still never run the full suite.
test('The brief tells the agent to split independent work across subagents', () => {
  const brief = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  expect(brief).toMatch(/subagents/i);
  expect(brief).toMatch(/in parallel/i);
  expect(brief).not.toContain("don't start subagents");
});

// #1642 (comment 2026-12-08): subagents never run tests, not even single ones; they write code, lint and typecheck.
test('The brief tells subagents never to run tests', () => {
  const brief = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  expect(brief).toMatch(/subagents never run tests/i);
  expect(brief).not.toMatch(/single tests, lint and typecheck only/i);
});

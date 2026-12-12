/**
 * The tf-worker agent type holds the machine's contract, and its Bash hook refuses gh and pushes (#805). tf owns every GitHub write,
 * so an agent that pushes or calls gh would race it.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const run = (command: string) => spawnSync('node', [guard], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });

/** gh and pushes are refused in any form, and the message points the agent to comment.md. */
test.skip.each([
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

/** Commands that only mention push or gh in text, and ordinary work like lint, go through. */
test.skip.each(['git commit -m "push the fix"', 'git status', 'just lint', 'grep -r ghost .'])('The guard lets %s through', command => {
  expect(run(command).status).toBe(0);
});

/**
 * The agent type runs the guard on every Bash call and has only the coding tools. Agent is one of them, since an agent may start
 * subagents of its own (#1642).
 */
test.skip('The agent type runs the guard on Bash and keeps to the coding tools', () => {
  const agent = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  const [, frontmatter = '', brief = ''] = agent.split(/^---$/m);
  expect(frontmatter).toMatch(/^name: tf-worker$/m);
  expect(frontmatter).toMatch(/^tools: Read, Edit, Write, Glob, Grep, Bash, Agent$/m);
  expect(frontmatter).toContain('tf-worker-guard.mjs');
  expect(brief).toContain('comment.md');
  expect(brief).toMatch(/never push/i);
});

/** No pull request waits on Kevin, so the brief never asks for an approval line or a draft (#1207). */
test.skip("The brief never asks the agent to wait on Kevin's approval", () => {
  const brief = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  expect(brief).not.toContain("Needs Kevin's approval");
  expect(brief).not.toMatch(/draft/i);
});

/** An agent splits independent work across its own subagents and runs them in parallel (#1642). */
test.skip('The brief tells the agent to split independent work across subagents', () => {
  const brief = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  expect(brief).toMatch(/subagents/i);
  expect(brief).toMatch(/in parallel/i);
  expect(brief).not.toContain("don't start subagents");
});

/** Subagents never run tests, not even single ones; they write code, lint and typecheck (#1642). */
test.skip('The brief tells subagents never to run tests', () => {
  const brief = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  expect(brief).toMatch(/subagents never run tests/i);
  expect(brief).not.toMatch(/single tests, lint and typecheck only/i);
});

/** An agent refused a tool call finishes instead of waiting, so tf doesn't restart it into the same refusal (#1373). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** The worker's brief says to write comment.md and finish, and never to wait for an answer that won't come. */
test.skip('The brief tells a refused agent to finish, not wait', () => {
  const agent = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  const [, , brief = ''] = agent.split(/^---$/m);
  const line = brief.split('\n').find(l => /refused a tool call|tool call is refused|denied/i.test(l)) ?? '';
  expect(line).toContain('comment.md');
  expect(line).toMatch(/never wait/i);
});

/** The agent machine's README, the source of truth for agents, records the same rule with its issue. */
test.skip('The agent machine README describes what a refused agent does', () => {
  const readme = readFileSync(`${root}packages/state-machines/agent/README.md`, 'utf8');
  expect(readme).toMatch(/refused a tool call[^\n]*#1373/);
});

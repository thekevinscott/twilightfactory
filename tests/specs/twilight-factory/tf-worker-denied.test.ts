import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// #1373: an agent refused a tool call finishes instead of waiting, so tf does not restart it into the same refusal.

const root = fileURLToPath(new URL('../../../', import.meta.url));

test('The brief tells a refused agent to finish, not wait', () => {
  const agent = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  const [, , brief = ''] = agent.split(/^---$/m);
  const line = brief.split('\n').find(l => /refused a tool call|tool call is refused|denied/i.test(l)) ?? '';
  expect(line).toContain('comment.md');
  expect(line).toMatch(/never wait/i);
});

test('The agent machine README describes what a refused agent does', () => {
  const readme = readFileSync(`${root}packages/state-machines/agent/README.md`, 'utf8');
  expect(readme).toMatch(/refused a tool call[^\n]*#1373/);
});

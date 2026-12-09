/**
 * One scheduled agent whose step fails, here on a cron that doesn't parse, leaves the others to run (#1598).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { tickScheduledAgents } from '../../../../packages/twilight-factory/src/scheduled-agents.ts';
import { checkout, fakeGitHub, repo } from './fakes.ts';

const agent = (cwd: string, name: string, cron: string) => {
  const dir = path.join(cwd, 'agents', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'agent.json'), JSON.stringify({ name, cron, label: name }));
  writeFileSync(path.join(dir, 'system.md'), `The ${name} agent.\n`);
};

/** The bad agent's error is reported once and gets no worktree. The good agent still gets its run, so one broken agent.json can't stop every schedule. */
test('A scheduled agent whose step fails leaves the other scheduled agents to run', async () => {
  const { cwd } = checkout();
  agent(cwd, 'bad', 'not a cron');
  agent(cwd, 'good', '0 * * * *');
  const context = {
    github: fakeGitHub().github,
    repo,
    cwd,
    pullRequests: { branch: async () => [], refresh: () => undefined },
    launch: () => async () => undefined,
    failing: async () => false,
  };
  const errors: unknown[] = [];
  await tickScheduledAgents(context, error => {
    errors.push(error);
  });
  const stateFile = path.join(cwd, '.worktrees', 'agent-good', '.state/scheduled/agent.json');
  expect(existsSync(stateFile)).toBe(true);
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'not-started', due: expect.any(String) });
  expect(existsSync(path.join(cwd, '.worktrees', 'agent-bad'))).toBe(false);
  expect(errors).toHaveLength(1);
});

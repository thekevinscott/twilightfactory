import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { type AgentTarget, agentImplementor } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { checkout, fakeGitHub, repo } from './fakes.ts';

// #1265: an agent's worktree gets the repo's install before the agent starts, so its commits pass the lint hook.

const STATE_FILE = '.state/agent/agent.json';

const setup = (config: string) => {
  const { cwd } = checkout();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), config);
  const target: AgentTarget = {
    github: fakeGitHub().github,
    repo,
    cwd,
    number: 12,
    branch: 'issue-12',
    from: 'main',
    stateFile: STATE_FILE,
    launch: async () => undefined,
    deliver: async () => undefined,
    delivered: async () => false,
    keepStateFile: true,
  };
  const dir = path.join(cwd, '.worktrees', target.branch);
  return { dir, actions: agentImplementor(target) };
};

test('CREATE_WORKTREE runs worktree_setup in the new worktree', async () => {
  const { dir, actions } = setup('worktree_setup = "pwd > set-up"\n');
  await actions.CREATE_WORKTREE();
  const ran = path.join(dir, 'set-up');
  expect(existsSync(ran) ? readFileSync(ran, 'utf8').trim() : undefined).toBe(dir);
});

test('CREATE_WORKTREE still writes the state file when worktree_setup fails', async () => {
  const { dir, actions } = setup('worktree_setup = "exit 3"\n');
  await actions.CREATE_WORKTREE();
  expect(JSON.parse(readFileSync(path.join(dir, STATE_FILE), 'utf8'))).toEqual({ state: 'not-started', tries: 0 });
});

test("This repo's worktree_setup installs dependencies", () => {
  const toml = readFileSync(new URL('../../../../.twilightfactory.toml', import.meta.url), 'utf8');
  expect(/^worktree_setup = "(?<command>.*)"$/m.exec(toml)?.groups?.command ?? '').toMatch(/\bjust install\b/);
});

/**
 * An agent's worktree gets the repo's install before the agent starts, so its commits pass the lint hook (#1265).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { type AgentTarget, agentImplementor } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { checkout, fakeGitHub, repo } from './fakes.ts';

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

/** The command from `.twilightfactory.toml` runs with the new worktree as its working directory, not the main checkout. */
test('CREATE_WORKTREE runs worktree_setup in the new worktree', async () => {
  const { dir, actions } = setup('worktree_setup = "pwd > set-up"\n');
  await actions.CREATE_WORKTREE();
  const ran = path.join(dir, 'set-up');
  expect(existsSync(ran) ? readFileSync(ran, 'utf8').trim() : undefined).toBe(dir);
});

/** A failed install must not leave the worktree without a state file, or the agent machine would never start the agent. */
test('CREATE_WORKTREE still writes the state file when worktree_setup fails', async () => {
  const { dir, actions } = setup('worktree_setup = "exit 3"\n');
  await actions.CREATE_WORKTREE();
  expect(JSON.parse(readFileSync(path.join(dir, STATE_FILE), 'utf8'))).toEqual({ state: 'not-started', tries: 0 });
});

/** Reads this repo's real config, so the lint hook that `just install` sets up is in place in every agent worktree. */
test("This repo's worktree_setup installs dependencies", () => {
  const toml = readFileSync(new URL('../../../../.twilightfactory.toml', import.meta.url), 'utf8');
  expect(/^worktree_setup = "(?<command>.*)"$/m.exec(toml)?.groups?.command ?? '').toMatch(/\bjust install\b/);
});

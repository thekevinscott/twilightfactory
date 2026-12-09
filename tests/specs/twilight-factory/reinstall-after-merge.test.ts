/** Code merged into an agent's worktree can add a dependency, so the worktree's install runs again after it (#1426). */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { type AgentTarget, agentImplementor } from '../../../packages/twilight-factory/src/implementors/agent.ts';
import { issueAgentPrompt } from '../../../packages/twilight-factory/src/issue-machines.ts';
import { pullRequestAgentPrompt } from '../../../packages/twilight-factory/src/pull-request-agent.ts';
import { checkout, commitChange, fakeGitHub, git, repo } from './implementors/fakes.ts';

const setup = () => {
  const { cwd } = checkout();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), 'worktree_setup = "echo ran >> set-up"\n');
  const target: AgentTarget = {
    github: fakeGitHub().github,
    repo,
    cwd,
    number: 12,
    branch: 'issue-12',
    from: 'main',
    stateFile: '.state/agent/agent.json',
    launch: async () => undefined,
    deliver: async () => undefined,
    delivered: async () => false,
    keepStateFile: true,
  };
  const dir = path.join(cwd, '.worktrees', target.branch);
  const runs = () => (existsSync(path.join(dir, 'set-up')) ? readFileSync(path.join(dir, 'set-up'), 'utf8').trim().split('\n').length : 0);
  return { cwd, runs, actions: agentImplementor(target) };
};

/** When the worktree catches up to new commits on `main`, `worktree_setup` runs a second time so new dependencies are there. */
test('START_AGENT runs worktree_setup again when it fast-forwards the worktree to new commits on main', async () => {
  const { cwd, runs, actions } = setup();
  await actions.CREATE_WORKTREE();
  commitChange(cwd, '-m', 'adds a dependency');
  git(cwd, 'push', '-q', 'origin', 'main');
  await actions.START_AGENT();
  expect(runs()).toBe(2);
});

/** A worktree with nothing new skips the install, which can take minutes. */
test('START_AGENT does not run worktree_setup again when the worktree is already current', async () => {
  const { runs, actions } = setup();
  await actions.CREATE_WORKTREE();
  await actions.START_AGENT();
  expect(runs()).toBe(1);
});

const pr = { number: 40, url: 'https://github.com/owner/name/pull/40', head: 'fix-thing', base: 'main' };

const prompts = async () => {
  const { github } = fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/comments') ? [] : { title: 't', body: 'b' }));
  return { issue: await issueAgentPrompt(github, repo, 12), pullRequest: pullRequestAgentPrompt(pr, []) };
};

/** An agent that merges `main` itself must reinstall too, so both prompts say when and where to find the command. */
test.each(['issue', 'pullRequest'] as const)("The %s agent's task says to install again after a merge that changes a lockfile", async kind => {
  const prompt = (await prompts())[kind];
  expect(prompt).toMatch(/merge changed a lockfile.*`worktree_setup`.*`\.twilightfactory\.toml`/s);
});

import path from 'node:path';
import { expect, test } from 'vitest';
import { pullRequestAgent, pullRequestImplementor } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

// #779: tf acts on each state of the pull request machine (packages/state-machines/pull-request/README.md).

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

const setup = () => {
  const github = fakeGitHub(() => ({ data: {} }));
  let entered = 0;
  const actions = pullRequestImplementor({ github: github.github, repo, pr, agent: async () => { entered += 1; } });
  return { github, actions, entered: () => entered };
};

test('It has an action for every state of the pull request machine', () => {
  expect(Object.keys(setup().actions).toSorted()).toEqual(['AGENT', 'DISABLE_AUTOMERGE', 'MERGE', 'SET_TO_AUTOMERGE', 'WAIT']);
});

test('SET_TO_AUTOMERGE turns on auto-merge', async () => {
  const { github, actions } = setup();
  await actions.SET_TO_AUTOMERGE();
  expect(github.requests.map(({ body }) => String(body?.query))).toEqual([expect.stringContaining('enablePullRequestAutoMerge')]);
  expect(github.requests[0]?.body?.variables).toMatchObject({ pullRequestId: 'PR_40' });
});

test('DISABLE_AUTOMERGE turns off auto-merge (#915)', async () => {
  const { github, actions, entered } = setup();
  await actions.DISABLE_AUTOMERGE();
  expect(github.requests.map(({ body }) => String(body?.query))).toEqual([expect.stringContaining('disablePullRequestAutoMerge')]);
  expect(github.requests[0]?.body?.variables).toMatchObject({ pullRequestId: 'PR_40' });
  expect(entered()).toBe(0);
});

test('MERGE merges the pull request (#1050)', async () => {
  const { github, actions, entered } = setup();
  await actions.MERGE();
  expect(github.requests.map(({ body }) => String(body?.query))).toEqual([expect.stringContaining('mergePullRequest')]);
  expect(github.requests[0]?.body?.variables).toMatchObject({ pullRequestId: 'PR_40', mergeMethod: 'MERGE' });
  expect(entered()).toBe(0);
});

test('AGENT enters the agent machine', async () => {
  const { github, actions, entered } = setup();
  await actions.AGENT();
  expect(entered()).toBe(1);
  expect(github.requests).toEqual([]);
});

test('WAIT does nothing', async () => {
  const { github, actions, entered } = setup();
  await actions.WAIT();
  expect([github.requests, entered()]).toEqual([[], 0]);
});

test("The PR's agent works on the PR's branch and its DELIVER pushes it", async () => {
  const { cwd, origin } = checkout();
  git(cwd, 'push', '-q', 'origin', 'main:issue-12');
  const github = fakeGitHub();
  const target = pullRequestAgent({ github: github.github, repo, cwd, pr, launch: async () => undefined });
  expect(target).toMatchObject({ number: 40, branch: 'issue-12', from: 'issue-12', stateFile: '.state/pr/agent.json', keepStateFile: false });
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'fetch', '-q', 'origin', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12', 'origin/issue-12');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Resolve the conflict');
  await target.deliver(dir);
  expect(git(origin, 'log', '-1', '--format=%s', 'issue-12')).toBe('Resolve the conflict');
  expect(github.requests).toEqual([]);
});

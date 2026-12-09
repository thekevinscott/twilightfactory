import path from 'node:path';
import { expect, test } from 'vitest';
import { pullRequestAgent, pullRequestImplementor } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { commitChange, checkout, fakeGitHub, git, repo } from './fakes.ts';

// #779: tf acts on each state of the pull request machine (packages/state-machines/pull-request/README.md).

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

const setup = () => {
  const github = fakeGitHub(() => ({ data: {} }));
  let entered = 0;
  const actions = pullRequestImplementor({
    github: github.github,
    repo,
    pr,
    agent: async () => {
      entered += 1;
    },
  });
  return { github, actions, entered: () => entered };
};

test('It has an action for every state of the pull request machine', () => {
  expect(Object.keys(setup().actions).toSorted()).toEqual(['AGENT', 'DISABLE_AUTOMERGE', 'SET_TO_AUTOMERGE', 'STOP_AGENT', 'STUCK', 'WAIT']);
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
});

// #1188: the PR's body follows the branch, so a reworked PR shows its current summary and diagrams.
test("The PR's DELIVER rewrites the body of an issue's PR from its branch", async () => {
  const { cwd } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Fix the thing', '-m', 'The thing now returns early on empty input.');
  git(dir, 'push', '-q', 'origin', 'issue-12');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Act on review', '-m', 'A later body.');
  const github = fakeGitHub();
  const target = pullRequestAgent({ github: github.github, repo, cwd, pr, launch: async () => undefined });
  await target.deliver(dir);
  const updated = github.requests.filter(({ method }) => method !== 'GET');
  expect(updated.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual(['PATCH /repos/owner/name/pulls/40']);
  expect(updated[0]?.body?.body).toBe('A later body.\n\nFixes #12');
});

// #1188: diagrams in a commit body go stale once the agent reworks the machine, so the body never copies them.
test("The PR's DELIVER leaves mermaid in commit bodies out of the PR's body", async () => {
  const { cwd } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  const diagram = (heading: string, edge: string) => [heading, '', '```mermaid', 'flowchart TD', `    ${edge}`, '```'].join('\n');
  commitChange(dir, '-m', 'Fix the thing', '-m', 'The thing waits now.', '-m', diagram('### After', 'A --> B'), '-m', diagram('### Before', 'A --> C'));
  const github = fakeGitHub();
  const target = pullRequestAgent({ github: github.github, repo, cwd, pr, launch: async () => undefined });
  await target.deliver(dir);
  const updated = github.requests.find(({ method }) => method === 'PATCH');
  expect(updated?.body?.body).toBe('The thing waits now.\n\nFixes #12');
});

test("The PR's DELIVER leaves the body of a PR from another branch alone", async () => {
  const { cwd, origin } = checkout();
  const dir = path.join(cwd, '.worktrees', 'kevin-tweak');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'kevin-tweak');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Tweak');
  const github = fakeGitHub();
  const target = pullRequestAgent({ github: github.github, repo, cwd, pr: { ...pr, head: 'kevin-tweak' }, launch: async () => undefined });
  await target.deliver(dir);
  expect(git(origin, 'log', '-1', '--format=%s', 'kevin-tweak')).toBe('Tweak');
  // DELIVER reads whether the PR merged first (#1806); it writes nothing.
  expect(github.requests.filter(({ method }) => method !== 'GET')).toEqual([]);
});

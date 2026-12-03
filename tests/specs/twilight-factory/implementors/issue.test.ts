import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { issueAgent, issueImplementor } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

// #779: tf acts on each state of the issue machine (packages/state-machines/issue/README.md).

const setup = () => {
  const { cwd, origin } = checkout();
  const github = fakeGitHub();
  let entered = 0;
  let stops = 0;
  const actions = issueImplementor({ github: github.github, repo, cwd, issue: 12, agent: async () => { entered += 1; }, stopAgent: () => { stops += 1; } });
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  return { cwd, origin, dir, github, actions, entered: () => entered, stops: () => stops };
};

test('It has an action for every state of the issue machine', () => {
  expect(Object.keys(setup().actions).toSorted()).toEqual(['AGENT', 'CLEANUP', 'CLOSE', 'STOP_AGENT', 'WAIT']);
});

test('CLOSE closes the epic', async () => {
  const { github, actions } = setup();
  await actions.CLOSE();
  expect(github.requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual(['PATCH /repos/owner/name/issues/12']);
  expect(github.requests[0]?.body).toMatchObject({ state: 'closed' });
});

test("STOP_AGENT asks the mod to stop the issue's agent and sets its state to stopped", async () => {
  const { cwd, dir, actions, stops } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'working', tries: 1, pid: 1 }));
  await actions.STOP_AGENT();
  expect(stops()).toBe(1);
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'stopped', tries: 1 });
});

test('CLEANUP removes the worktree and its branch', async () => {
  const { cwd, dir, actions } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  await actions.CLEANUP();
  expect(existsSync(dir)).toBe(false);
  expect(git(cwd, 'branch', '--list', 'issue-12')).toBe('');
});

test('AGENT enters the agent machine', async () => {
  const { github, actions, entered } = setup();
  await actions.AGENT();
  expect(entered()).toBe(1);
  expect(github.requests).toEqual([]);
});

const commitIn = (cwd: string, dir: string) => {
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Fix the thing');
};

const delivering = (pulls: unknown[]) => fakeGitHub(({ url, body }) => {
  if (url.endsWith('/graphql')) {
    const query = String(body?.query);
    if (query.includes('IssuePullRequests')) { return { data: { repository: { issue: { closedByPullRequestsReferences: { nodes: pulls } } } } }; }
    if (query.includes('RepositoryId')) { return { data: { repository: { id: 'R_1' } } }; }
    if (query.includes('PullRequestCreate')) { return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } }; }
    return { data: {} };
  }
  if (url.endsWith('/pulls/40')) { return { node_id: 'PR_40', draft: false }; }
  return {};
});

const graphql = (requests: { url: string; body: Record<string, unknown> | undefined }[]) =>
  requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query).match(/(?:query|mutation) (?<name>\w+)/)?.groups?.name);

test("The issue's DELIVER pushes the branch and opens a PR that fixes the issue, with auto-merge on", async () => {
  const { cwd, origin, dir } = setup();
  commitIn(cwd, dir);
  const github = delivering([]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 'The thing is broken', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(git(origin, 'log', '-1', '--format=%s', 'issue-12')).toBe('Fix the thing');
  expect(graphql(github.requests)).toEqual(['IssuePullRequests', 'RepositoryId', 'PullRequestCreate', 'EnableAutoMerge']);
  const created = github.requests.find(({ body }) => String(body?.query).includes('PullRequestCreate'));
  const { input } = (created?.body?.variables ?? {}) as { input: { headRefName: string; baseRefName: string; title: string; body: string } };
  expect(input).toMatchObject({ headRefName: 'issue-12', baseRefName: 'main', title: 'The thing is broken' });
  expect(input.body).toContain('Fixes #12');
  expect(github.requests.some(({ url }) => url.endsWith('/issues/40/labels'))).toBe(false);
  expect(target).toMatchObject({ branch: 'issue-12', from: 'main', stateFile: '.state/agent/agent.json', keepStateFile: true });
});

test("The issue's DELIVER labels the PR run-ci when the issue is labeled red", async () => {
  const { cwd, dir } = setup();
  commitIn(cwd, dir);
  const github = delivering([]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 'main is red', labels: ['red', 'claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  const labeled = github.requests.find(({ url }) => url.endsWith('/issues/40/labels'));
  expect(labeled?.body?.labels).toEqual(['run-ci']);
});

test("The issue's DELIVER only pushes once its PR exists", async () => {
  const { cwd, origin, dir } = setup();
  commitIn(cwd, dir);
  const github = delivering([{ number: 40, headRefName: 'issue-12', headRefOid: 'x', merged: false, closed: false, isDraft: false }]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(git(origin, 'log', '-1', '--format=%s', 'issue-12')).toBe('Fix the thing');
  expect(graphql(github.requests)).toEqual(['IssuePullRequests']);
});

test("The issue's DELIVER opens a draft without auto-merge when a commit says it needs Kevin's approval", async () => {
  const { cwd, dir } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Add a state to the agent machine', '-m', "Needs Kevin's approval: changes the state machine");
  const github = delivering([]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(graphql(github.requests)).toEqual(['IssuePullRequests', 'RepositoryId', 'PullRequestCreate']);
  const created = github.requests.find(({ body }) => String(body?.query).includes('PullRequestCreate'));
  const { input } = (created?.body?.variables ?? {}) as { input: { body: string; draft: boolean } };
  expect(input.draft).toBe(true);
  expect(input.body.split('\n')[0]).toBe("Needs Kevin's approval: changes the state machine");
  expect(input.body).toContain('Add a state to the agent machine');
  expect(input.body).toContain('Fixes #12');
});

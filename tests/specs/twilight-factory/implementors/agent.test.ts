import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { type AgentTarget, agentImplementor } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

// #779: tf acts on each state of the agent machine (packages/state-machines/agent/README.md).

const STATE_FILE = '.state/agent/agent.json';

const setup = (extra: Partial<AgentTarget> = {}) => {
  const { cwd } = checkout();
  const github = fakeGitHub();
  const launched: string[] = [];
  const delivered: string[] = [];
  const target: AgentTarget = {
    github: github.github,
    repo,
    cwd,
    number: 12,
    branch: 'issue-12',
    from: 'main',
    stateFile: STATE_FILE,
    launch: async worktree => { launched.push(worktree); },
    deliver: async worktree => { delivered.push(worktree); },
    keepStateFile: true,
    ...extra,
  };
  const dir = path.join(cwd, '.worktrees', target.branch);
  const stateFile = path.join(dir, target.stateFile);
  const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  return { cwd, dir, stateFile, readState, github, launched, delivered, actions: agentImplementor(target) };
};

const withState = (stateFile: string, state: object) => {
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state));
};

const paths = (requests: { method: string; url: string }[]) => requests.map(({ method, url }) => `${method} ${decodeURIComponent(new URL(url).pathname)}`);

test('It has an action for every state of the agent machine', () => {
  expect(Object.keys(setup().actions).toSorted()).toEqual(['COMMENT', 'CREATE_WORKTREE', 'DELIVER', 'START_AGENT', 'WAIT']);
});

test('CREATE_WORKTREE checks out the worktree and writes a not-started state file that git ignores', async () => {
  const { dir, readState, actions } = setup();
  await actions.CREATE_WORKTREE();
  expect(git(dir, 'branch', '--show-current')).toBe('issue-12');
  expect(readState()).toEqual({ state: 'not-started', tries: 0 });
  expect(git(dir, 'status', '--porcelain')).toBe('');
});

test("CREATE_WORKTREE starts a new branch from the parent's origin branch", async () => {
  const { cwd, dir, actions } = setup({ branch: 'fix-thing', from: 'fix-thing' });
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'On the PR');
  git(cwd, 'push', '-q', 'origin', 'HEAD:fix-thing');
  await actions.CREATE_WORKTREE();
  expect(git(dir, 'log', '-1', '--format=%s')).toBe('On the PR');
  expect(git(dir, 'branch', '--show-current')).toBe('fix-thing');
});

test('CREATE_WORKTREE writes the state file into a worktree that already exists', async () => {
  const { cwd, dir, readState, actions } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  await actions.CREATE_WORKTREE();
  expect(readState()).toEqual({ state: 'not-started', tries: 0 });
});

test('START_AGENT removes the complete label and the old comment, counts the try and launches the agent', async () => {
  const { dir, stateFile, readState, github, launched, actions } = setup();
  await actions.CREATE_WORKTREE();
  withState(stateFile, { state: 'complete', tries: 2, seen: '2026-12-01T00:00:00Z' });
  writeFileSync(path.join(path.dirname(stateFile), 'comment.md'), 'old');
  await actions.START_AGENT();
  expect(paths(github.requests)).toEqual(['DELETE /repos/owner/name/issues/12/labels/complete']);
  expect(existsSync(path.join(path.dirname(stateFile), 'comment.md'))).toBe(false);
  expect(readState()).toMatchObject({ tries: 3 });
  expect(launched).toEqual([dir]);
});

test('COMMENT posts comment.md on the target and labels it complete', async () => {
  const { stateFile, github, actions } = setup();
  await actions.CREATE_WORKTREE();
  writeFileSync(path.join(path.dirname(stateFile), 'comment.md'), 'Which one did you mean?');
  await actions.COMMENT();
  expect(paths(github.requests)).toEqual(['POST /repos/owner/name/issues/12/comments', 'POST /repos/owner/name/issues/12/labels']);
  expect(String(github.requests[0]?.body?.body)).toContain('Which one did you mean?');
  expect(github.requests[1]?.body?.labels).toEqual(['complete']);
});

test('DELIVER runs the parent deliver and keeps the state file when the parent says so', async () => {
  const { dir, stateFile, delivered, actions } = setup();
  await actions.CREATE_WORKTREE();
  await actions.DELIVER();
  expect(delivered).toEqual([dir]);
  expect(existsSync(stateFile)).toBe(true);
});

test('DELIVER deletes the state file when the parent says so', async () => {
  const { stateFile, delivered, actions } = setup({ stateFile: '.state/pr/agent.json', keepStateFile: false });
  await actions.CREATE_WORKTREE();
  await actions.DELIVER();
  expect(delivered).toHaveLength(1);
  expect(existsSync(stateFile)).toBe(false);
});

test('WAIT does nothing', async () => {
  const { github, launched, delivered, actions } = setup();
  await actions.WAIT();
  expect([github.requests, launched, delivered]).toEqual([[], [], []]);
});

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { type AgentTarget, agentStep, targetLastChange } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

// #783: one tick of the agent machine reads its inputs from the worktree, the state file and the OS, and acts.

const STATE_FILE = '.state/agent/agent.json';

const setup = (extra: Partial<AgentTarget> = {}) => {
  const { cwd } = checkout();
  const github = fakeGitHub();
  const launched: { dir: string; seen: string | undefined }[] = [];
  const delivered: string[] = [];
  const target: AgentTarget = {
    github: github.github,
    repo,
    cwd,
    number: 12,
    branch: 'issue-12',
    from: 'main',
    stateFile: STATE_FILE,
    launch: async (worktree, _stateFile, seen) => {
      launched.push({ dir: worktree, seen });
    },
    deliver: async worktree => {
      delivered.push(worktree);
    },
    delivered: async () => false,
    keepStateFile: true,
    ...extra,
  };
  const dir = path.join(cwd, '.worktrees', target.branch);
  const stateFile = path.join(dir, STATE_FILE);
  const withState = (state: object) => {
    mkdirSync(path.dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify(state));
  };
  const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const step = ({ lastChange }: { lastChange?: string } = {}) => agentStep(target, { lastChange });
  return { cwd, dir, withState, readState, github, launched, delivered, step, target };
};

const DEAD_PID = 2 ** 22 + 1;
const commit = (dir: string) => git(dir, 'commit', '-q', '--allow-empty', '-m', 'work');

test('With no worktree, it creates the worktree and its state file', async () => {
  const { step, readState, launched } = setup();
  expect(await step()).toBe('CREATE_WORKTREE');
  expect(readState()).toEqual({ state: 'not-started', tries: 0 });
  expect(launched).toEqual([]);
});

test('A not-started agent is launched with the time of the target latest change', async () => {
  const { step, dir, launched, readState } = setup();
  await step();
  expect(await step({ lastChange: '2026-12-01T00:00:00Z' })).toBe('START_AGENT');
  expect(launched).toEqual([{ dir, seen: '2026-12-01T00:00:00Z' }]);
  expect(readState()).toMatchObject({ tries: 1 });
});

test('A working agent whose process is alive is left to work', async () => {
  const { step, withState, launched } = setup();
  await step();
  withState({ state: 'working', tries: 1, pid: process.pid });
  expect(await step()).toBe('WAIT');
  expect(launched).toEqual([]);
});

test('A working agent whose process is dead is started again', async () => {
  const { step, withState, launched } = setup();
  await step();
  withState({ state: 'working', tries: 1, pid: DEAD_PID });
  expect(await step()).toBe('START_AGENT');
  expect(launched).toHaveLength(1);
});

test('A complete agent is started again when the target changed after it last saw it', async () => {
  const { step, withState, launched } = setup();
  await step();
  withState({ state: 'complete', tries: 1, seen: '2026-12-01T00:00:00Z' });
  expect(await step({ lastChange: '2026-12-02T00:00:00Z' })).toBe('START_AGENT');
  expect(launched.map(({ seen }) => seen)).toEqual(['2026-12-02T00:00:00Z']);
});

test('A complete agent with no commits posts its comment.md on the target', async () => {
  const { step, withState, dir, github } = setup();
  await step();
  withState({ state: 'complete', tries: 1 });
  writeFileSync(path.join(dir, path.dirname(STATE_FILE), 'comment.md'), 'Which one did you mean?');
  expect(await step()).toBe('COMMENT');
  expect(github.requests.map(({ method }) => method)).toEqual(['POST']);
  expect(String(github.requests[0]?.body?.body)).toContain('Which one did you mean?');
});

// #1463: the state file, not a complete label, says the comment is posted.
test('A complete agent with no commits whose comment is posted waits', async () => {
  const { step, withState, github } = setup();
  await step();
  withState({ state: 'complete', tries: 1 });
  expect(await step()).toBe('COMMENT');
  const posted = github.requests.length;
  expect(await step()).toBe('WAIT');
  expect(github.requests.length).toBe(posted);
});

test('A restarted agent with no commits of its own starts from the latest main, and posts nothing (#1164)', async () => {
  const { step, withState, dir, cwd, github, launched } = setup();
  await step();
  withState({ state: 'complete', tries: 1 });
  writeFileSync(path.join(dir, path.dirname(STATE_FILE), 'comment.md'), 'Blocked on #1156.');
  expect(await step()).toBe('COMMENT');
  git(cwd, 'commit', '-q', '--allow-empty', '-m', '#1156 lands');
  git(cwd, 'push', '-q', 'origin', 'main');
  const posted = github.requests.length;
  expect(await step({ lastChange: '2026-12-07T00:00:00Z' })).toBe('START_AGENT');
  expect(github.requests.slice(posted).filter(({ method }) => method === 'POST')).toEqual([]);
  expect(launched).toEqual([{ dir, seen: '2026-12-07T00:00:00Z' }]);
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(cwd, 'rev-parse', 'main'));
});

test('A restarted agent with commits of its own keeps its base', async () => {
  const { step, withState, dir, cwd } = setup();
  await step();
  withState({ state: 'working', tries: 1, pid: DEAD_PID });
  commit(dir);
  const own = git(dir, 'rev-parse', 'HEAD');
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'main moves');
  git(cwd, 'push', '-q', 'origin', 'main');
  expect(await step()).toBe('START_AGENT');
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(own);
});

test('A complete agent with commits that are not delivered delivers them', async () => {
  const { step, withState, dir, delivered } = setup();
  await step();
  withState({ state: 'complete', tries: 1 });
  commit(dir);
  expect(await step()).toBe('DELIVER');
  expect(delivered).toEqual([dir]);
});

test('A complete agent whose commits are delivered waits', async () => {
  const { step, withState, dir, delivered } = setup({ delivered: async () => true });
  await step();
  withState({ state: 'complete', tries: 1 });
  commit(dir);
  expect(await step()).toBe('WAIT');
  expect(delivered).toEqual([]);
});

test("The target's latest change ignores tf's own comments", () => {
  const comments = [
    { body: 'Please also cover the empty case.', createdAt: '2026-12-01T00:00:00Z' },
    { body: 'Which one did you mean?\n\n<!-- tf:agent-comment -->', createdAt: '2026-12-02T00:00:00Z' },
  ];
  expect(targetLastChange(comments)).toBe('2026-12-01T00:00:00Z');
  expect(targetLastChange([])).toBeUndefined();
});

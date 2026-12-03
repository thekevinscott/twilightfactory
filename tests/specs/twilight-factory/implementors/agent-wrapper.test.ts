import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { agentWrapper } from '../../../../packages/twilight-factory/src/agent-wrapper.ts';

// #783: START_AGENT launches the agent through a wrapper that keeps the state file (packages/state-machines/agent/README.md).

const setup = (state: object = { state: 'not-started', tries: 1 }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-wrapper-'));
  const stateFile = path.join(dir, '.state', 'agent', 'agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state));
  const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  return { dir, stateFile, readState };
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('The wrapper sets the state to working with the agent pid and seen, and keeps tries', async () => {
  const { dir, stateFile, readState } = setup();
  const launch = agentWrapper(() => ['sleep', '5']);
  await launch(dir, stateFile, '2026-12-01T00:00:00Z');
  const state = readState();
  expect(state).toMatchObject({ state: 'working', tries: 1, seen: '2026-12-01T00:00:00Z' });
  expect(alive(state.pid)).toBe(true);
  process.kill(state.pid);
});

test('The wrapper runs the agent in the worktree', async () => {
  const { dir, stateFile } = setup();
  await agentWrapper(() => ['sh', '-c', 'pwd > where'])(dir, stateFile, undefined);
  await vi.waitFor(() => expect(readFileSync(path.join(dir, 'where'), 'utf8').trim()).toBe(dir));
});

test('The wrapper sets the state to complete when the agent exits cleanly', async () => {
  const { dir, stateFile, readState } = setup();
  await agentWrapper(() => ['true'])(dir, stateFile, undefined);
  await vi.waitFor(() => expect(readState()).toMatchObject({ state: 'complete', tries: 1 }));
});

test('An agent that fails stays working with a dead pid', async () => {
  const { dir, stateFile, readState } = setup();
  await agentWrapper(() => ['sh', '-c', 'sleep 0.2; exit 3'])(dir, stateFile, undefined);
  const { pid } = readState();
  await vi.waitFor(() => expect(alive(pid)).toBe(false));
  await setTimeout(300);
  expect(readState()).toMatchObject({ state: 'working', pid });
});

test('The launch fails when the agent cannot start', async () => {
  const { dir, stateFile, readState } = setup();
  await expect(agentWrapper(() => ['/no/such/agent'])(dir, stateFile, undefined)).rejects.toThrow();
  expect(readState()).toEqual({ state: 'not-started', tries: 1 });
});

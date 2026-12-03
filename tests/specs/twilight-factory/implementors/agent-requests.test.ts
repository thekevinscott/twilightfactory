import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { journalRequests, requestAgent } from '../../../../packages/twilight-factory/src/agent-requests.ts';

// #805: START_AGENT and STOP_AGENT are requests the Claude Code mod carries out; tf's loop writes them to its journal.

const setup = (state: object = { state: 'not-started', tries: 1 }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-request-'));
  const stateFile = path.join(dir, '.state', 'agent', 'agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state));
  const lines: string[] = [];
  const requests = journalRequests(line => { lines.push(line); });
  return { dir, stateFile, lines, requests };
};

test('START_AGENT asks the mod for a subagent named for the target, with its worktree, prompt and seen', async () => {
  const { dir, stateFile, lines, requests } = setup();
  const launch = requestAgent(requests, 'issue #12', async () => 'Work on issue #12', 50);
  await launch(dir, stateFile, '2026-12-01T00:00:00Z');
  expect(lines).toHaveLength(1);
  const [kind, json] = [lines[0]?.slice(0, 'agent: start '.length), lines[0]?.slice('agent: start '.length)];
  expect(kind).toBe('agent: start ');
  expect(JSON.parse(json ?? '')).toEqual({ name: 'issue #12', dir, stateFile, prompt: 'Work on issue #12', seen: '2026-12-01T00:00:00Z' });
  expect(lines[0]?.endsWith('\n')).toBe(true);
});

test('The launch resolves once the mod marks the state file working', async () => {
  const { dir, stateFile, requests } = setup();
  const launch = requestAgent(requests, 'issue #12', async () => 'p', 5000);
  setTimeout(() => writeFileSync(stateFile, JSON.stringify({ state: 'working', tries: 1, pid: process.pid, agent: 'a1' })), 50);
  const started = Date.now();
  await launch(dir, stateFile, undefined);
  expect(Date.now() - started).toBeLessThan(4000);
});

test('With no mod to answer, the launch gives up quietly and leaves the state file as it was', async () => {
  const { dir, stateFile, requests } = setup({ state: 'working', tries: 2 });
  await requestAgent(requests, 'pr #40', async () => 'p', 100)(dir, stateFile, undefined);
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toEqual({ state: 'working', tries: 2 });
});

test('STOP_AGENT asks the mod to stop the subagent by name', () => {
  const { lines, requests } = setup();
  requests.stop('issue #12');
  expect(lines).toEqual(['agent: stop {"name":"issue #12"}\n']);
});

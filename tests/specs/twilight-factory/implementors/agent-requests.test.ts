import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { journalRequests, requestAgent } from '../../../../packages/twilight-factory/src/agent-requests.ts';

// #805: START_AGENT and STOP_AGENT are requests the Claude Code mod carries out; tf's loop writes them to its journal.
// #817: a start request names its target and worktree only; journald splits a long line, so the mod fetches the prompt.

const setup = (state: object = { state: 'not-started', tries: 1 }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-request-'));
  const stateFile = path.join(dir, '.state', 'agent', 'agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state));
  const lines: string[] = [];
  const requests = journalRequests(line => {
    lines.push(line);
  });
  return { dir, stateFile, lines, requests };
};

test('START_AGENT asks the mod for a subagent for the target, with its worktree and seen, and no prompt', async () => {
  const { dir, stateFile, lines, requests } = setup();
  const launch = requestAgent(requests, { kind: 'issue', number: 12 }, 50);
  await launch(dir, stateFile, '2026-12-01T00:00:00Z');
  expect(lines).toHaveLength(1);
  const [kind, json] = [lines[0]?.slice(0, 'agent: start '.length), lines[0]?.slice('agent: start '.length)];
  expect(kind).toBe('agent: start ');
  expect(JSON.parse(json ?? '')).toEqual({ kind: 'issue', number: 12, dir, stateFile, seen: '2026-12-01T00:00:00Z' });
  expect(lines[0]?.endsWith('\n')).toBe(true);
});

test('The launch resolves once the mod marks the state file working', async () => {
  const { dir, stateFile, requests } = setup();
  const launch = requestAgent(requests, { kind: 'issue', number: 12 }, 5000);
  setTimeout(() => writeFileSync(stateFile, JSON.stringify({ state: 'working', tries: 1, pid: process.pid, agent: 'a1' })), 50);
  const started = Date.now();
  await launch(dir, stateFile, undefined);
  expect(Date.now() - started).toBeLessThan(4000);
});

test('With no mod to answer, the launch gives up quietly and leaves the state file as it was', async () => {
  const { dir, stateFile, requests } = setup({ state: 'working', tries: 2 });
  await requestAgent(requests, { kind: 'pr', number: 40 }, 100)(dir, stateFile, undefined);
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toEqual({ state: 'working', tries: 2 });
});

test('STOP_AGENT asks the mod to stop the subagent by name', () => {
  const { lines, requests } = setup();
  requests.stop('issue #12');
  expect(lines).toEqual(['agent: stop {"name":"issue #12"}\n']);
});

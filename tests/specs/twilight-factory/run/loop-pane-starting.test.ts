/**
 * The mod shows an agent on its row from the moment tf asks for it, before the subagent has started and its state file
 * says working (#1334). The browser's copy of the pane marks rows from the live agents tf's loop reads off the state
 * files (#2144), so the mod notes the ask there too, and the loop counts that agent from then on (#2283).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { closeAgentTable } from '../../../../packages/twilight-factory/src/agent-table.ts';

const repos: string[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    closeAgentTable(repo);
  }
});

// Above any pid_max, so no process has it.
const GONE_PID = 2 ** 23;

const stateFile = (repo: string, worktree: string, kind: 'agent' | 'pr', state: object) => {
  const dir = path.join(repo, '.worktrees', worktree, '.state', kind);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'agent.json'), JSON.stringify(state));
};

/**
 * A state file not yet working that the mod marks as starting under a live session counts as that session's agent,
 * as the mod's row shows it: an issue's as `issue #N`, a pull request's by its worktree. One marked by a gone session
 * doesn't, and given the session that runs tf, only its own count (#2283).
 */
test('An agent the mod has asked for counts as live before its state file says working', async () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-live-starting-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  repos.push(repo);
  stateFile(repo, 'issue-5', 'agent', { state: 'not-started', tries: 1, starting: process.pid });
  stateFile(repo, 'issue-8', 'pr', { state: 'complete', tries: 2, starting: process.pid });
  stateFile(repo, 'issue-6', 'agent', { state: 'not-started', tries: 1, starting: GONE_PID });
  const { liveAgents } = await import('../../../../packages/twilight-factory/src/live-agents.ts');
  const worktree = (name: string) => path.join(repo, '.worktrees', name);
  const expected = [
    { description: 'issue #5', cwd: worktree('issue-5') },
    { description: 'pr issue-8', cwd: worktree('issue-8') },
  ];
  expect(await liveAgents(repo)).toEqual(expected);
  expect(await liveAgents(repo, String(process.pid))).toEqual(expected);
  expect(await liveAgents(repo, String(GONE_PID))).toEqual([]);
});

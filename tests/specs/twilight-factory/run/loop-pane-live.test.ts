/**
 * The mod marks each issue row from the session's live agents: the robot for an `issue #N` agent, a spinning dot for
 * any agent working in the issue's worktree. The review site's browser copy of the pane can't read Claude Code's agent
 * list, so tf's loop derives the same list from the agents' state files, which the mod keeps while each subagent runs,
 * and serves it in the pane's one read (#2144).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { loopUrl, serveActiveSession } from '../../../../packages/twilight-factory/src/active-session.ts';
import { closeAgentTable } from '../../../../packages/twilight-factory/src/agent-table.ts';

const servers: { close: () => void }[] = [];
const repos: string[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
  for (const repo of repos.splice(0)) {
    closeAgentTable(repo);
  }
});

const LIVE = [{ description: 'issue #5', cwd: '/repo/.worktrees/issue-5' }];

/** One GET of /pane answers the session's live agents beside the state, settings and scheduled agents (#2144). */
test("tf's loop serves the session's live agents in the pane's one read", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/loop-pane-live';
  servers.push(
    serveActiveSession(repo, {
      state: async () => ({ issues: [{ number: 5, title: 'Five' }], builtAt: new Date().toISOString() }),
      status: async () => ['one line'],
      agents: async () => [{ name: 'nightly' }],
      live: async () => LIVE,
    }),
  );
  await expect
    .poll(() =>
      fetch(`${loopUrl(repo)}pane`).then(
        async response => ({ status: response.status, body: await response.json() }),
        () => undefined,
      ),
    )
    .toMatchObject({ status: 200, body: { state: { issues: [{ number: 5 }] }, agents: [{ name: 'nightly' }], live: LIVE } });
}, 20_000);

// Above any pid_max, so no process has it.
const GONE_PID = 2 ** 23;

const stateFile = (repo: string, worktree: string, kind: 'agent' | 'pr', state: object) => {
  const dir = path.join(repo, '.worktrees', worktree, '.state', kind);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'agent.json'), JSON.stringify(state));
};

/**
 * An agent counts while its state file says working under a live session's pid: an issue's agent as `issue #N`, a pull
 * request's by its worktree, each with the worktree as its folder. One whose session is gone, or that finished, doesn't.
 * Given the session that runs tf, only its own agents count, as only they are in the mod's list (#2144).
 */
test('The live agents are the working state files of the session that runs tf', async () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-live-agents-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  repos.push(repo);
  stateFile(repo, 'issue-5', 'agent', { state: 'working', pid: process.pid, agent: 'a5' });
  stateFile(repo, 'issue-8', 'pr', { state: 'working', pid: process.pid, agent: 'a8' });
  stateFile(repo, 'issue-6', 'agent', { state: 'working', pid: GONE_PID, agent: 'a6' });
  stateFile(repo, 'issue-7', 'agent', { state: 'complete', agent: 'a7' });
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

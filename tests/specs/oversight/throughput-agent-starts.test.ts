/**
 * `tf throughput` counts how many times tf started an agent for each issue and pull request, so an agent that keeps
 * restarting, stuck or confused, stands out (#3219). It reads the starts from the transcripts Claude Code keeps for each
 * `issue #N` and `pr #N` subagent of the checkout's session, so it stores nothing of its own.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// One subagent's transcript in the checkout's Claude Code project, as Claude Code writes it: its meta names it, and its
// first line is when it started.
const started = (config: string, cwd: string, description: string, at: string) => {
  const project = path.join(config, 'projects', realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
  const id = Math.random().toString(16).slice(2);
  const folder = path.join(project, `session-${id}`, 'subagents');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'tf:tf-worker', cwd, description }));
  writeFileSync(
    path.join(folder, `agent-${id}.jsonl`),
    `${JSON.stringify({ type: 'user', timestamp: at, message: { role: 'user', content: 'Work on it' } })}\n${JSON.stringify({ type: 'assistant', timestamp: '2026-12-09T00:00:00Z' })}\n`,
  );
};

const throughput = async (cwd: string, config: string, ...args: string[]) =>
  (await promisify(execFile)(cli[0], [...cli.slice(1), 'throughput', ...args], { cwd, encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: config } }))
    .stdout;

/**
 * Issue 5's agent started three times, one of them before `--since`; pull request 7's once. A subagent that is not one
 * of tf's issue or pull-request agents doesn't count. Each start in the window counts, and a restart is any start but
 * the target's first.
 */
test.skip('tf throughput counts the agent starts and restarts of each issue and pull request', async () => {
  const cwd = gitRepo();
  const config = mkdtempSync(path.join(tmpdir(), 'tf-claude-'));
  started(config, cwd, 'issue #5', '2026-12-06T09:00:00Z');
  started(config, cwd, 'issue #5', '2026-12-07T10:00:00Z');
  started(config, cwd, 'issue #5', '2026-12-08T11:00:00Z');
  started(config, cwd, 'pr #7', '2026-12-07T12:00:00Z');
  started(config, cwd, 'Explore the code', '2026-12-07T13:00:00Z');

  const report = JSON.parse(await throughput(cwd, config, '--since', '2026-12-07', '--json'));

  expect(report.agents).toEqual([
    { target: 'issue #5', starts: 2, restarts: 2, at: ['2026-12-07T10:00:00.000Z', '2026-12-08T11:00:00.000Z'] },
    { target: 'pr #7', starts: 1, restarts: 0, at: ['2026-12-07T12:00:00.000Z'] },
  ]);
  expect(await throughput(cwd, config, '--since', '2026-12-07')).toMatch(/^issue #5\s+2\s+2$/m);
});

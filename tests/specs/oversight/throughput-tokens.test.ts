/**
 * `tf throughput` counts the tokens tf's agents spent, per day and per issue or pull request (#3213). It reads them from
 * the transcripts Claude Code already writes for each subagent, so nothing new is stored.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

interface Turn {
  id: string;
  at: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

const line = ({ id, at, input, output, cacheRead, cacheWrite }: Turn) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at,
    message: {
      id,
      role: 'assistant',
      content: [{ type: 'text', text: 'working' }],
      usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite },
    },
  });

// Lays out a subagent's transcript as Claude Code does: <config>/projects/<cwd with every other character as ->/<session>/subagents.
const transcript = (config: string, cwd: string, session: string, agent: string, description: string, lines: string[]) => {
  const folder = path.join(config, 'projects', realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, '-'), session, 'subagents');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, `agent-${agent}.jsonl`), `${lines.join('\n')}\n`);
  writeFileSync(path.join(folder, `agent-${agent}.meta.json`), JSON.stringify({ agentType: 'tf:tf-worker', description }));
};

/**
 * Each tf agent's turns add up by the day they happened and by the agent's issue or pull request. Claude Code writes a
 * turn's usage once per content block, so a repeated message counts once. Subagents that aren't tf's, and days before
 * `--since`, don't count.
 */
test.skip('tf throughput counts the tokens tf agents spent per day and per issue or pull request', async () => {
  const cwd = gitRepo();
  const config = mkdtempSync(path.join(tmpdir(), 'tf-claude-'));
  const turn = { input: 1, output: 10, cacheRead: 100, cacheWrite: 1000 };
  transcript(config, cwd, 'session-1', 'a1', 'issue #5', [
    JSON.stringify({ type: 'user', timestamp: '2026-12-07T09:59:00Z', message: { role: 'user', content: 'go' } }),
    line({ id: 'm1', at: '2026-12-07T10:00:00Z', ...turn }),
    line({ id: 'm1', at: '2026-12-07T10:00:01Z', ...turn }),
    line({ id: 'm2', at: '2026-12-08T10:00:00Z', ...turn }),
  ]);
  transcript(config, cwd, 'session-2', 'a2', 'pr #9', [line({ id: 'm3', at: '2026-12-08T11:00:00Z', ...turn })]);
  transcript(config, cwd, 'session-2', 'a3', 'Explore the code', [line({ id: 'm4', at: '2026-12-08T11:00:00Z', ...turn })]);
  transcript(config, cwd, 'session-2', 'a4', 'issue #6', [line({ id: 'm5', at: '2026-12-06T11:00:00Z', ...turn })]);

  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'throughput', '--since', '2026-12-07', '--json'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CONFIG_DIR: config },
  });
  const { tokens } = JSON.parse(stdout);

  expect(tokens).toEqual({
    days: [
      { day: '2026-12-07', input: 1, output: 10, cacheRead: 100, cacheWrite: 1000 },
      { day: '2026-12-08', input: 2, output: 20, cacheRead: 200, cacheWrite: 2000 },
    ],
    agents: [
      { agent: 'issue #5', input: 2, output: 20, cacheRead: 200, cacheWrite: 2000 },
      { agent: 'pr #9', input: 1, output: 10, cacheRead: 100, cacheWrite: 1000 },
    ],
  });
});

/**
 * A subagent the session started itself, then tf took over, still marks its issue's worktree done (#1990).
 *
 * A subagent named `issue #91` that the session started on its own works in the session's folder, not the issue's
 * worktree. tf's start request takes it over, and when it answers, the worktree's state file must say complete, or tf
 * never delivers its commits.
 */
import { execFileSync } from 'node:child_process';
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/** Takes over a running `issue #91` subagent with a start request, then checks the worktree's state file once it answers (#1990). */
test.skip("A start request that takes over a running subagent marks the worktree's state file complete when it answers", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Bash(node:*)'] } }));
  const dir = path.join(cwd, '.worktrees/issue-91');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-91', 'origin/main'], { cwd });
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'not-started', tries: 1 }));
  const fifo = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  execFileSync('mkfifo', [fifo]);
  const journal = createWriteStream(fifo);
  onTestFinished(() => {
    journal.end();
  });
  // The model starts a background subagent named `issue #91`; it and the session each wait for a `release` file, then answer.
  const env = { ...proxyEnv('tf-mod/adopted-agent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: fifo, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 20_000 });
  term.submit('work on #91');
  const messages = () => requestLog(log).filter(({ url }) => url.includes('/v1/messages'));
  await vi.waitFor(() => expect(messages().length).toBeGreaterThanOrEqual(3), { timeout: 20_000 });
  journal.write(`agent: start ${JSON.stringify({ kind: 'issue', number: 91, dir, stateFile })}\n`);
  const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  await vi.waitFor(() => expect(readState()).toMatchObject({ state: 'working', pid: expect.any(Number) }), { timeout: 10_000 });
  // Both commands run until the takeover has happened, then answer (#2748).
  for (const folder of [cwd, dir]) {
    writeFileSync(path.join(folder, 'release'), '');
  }
  await vi.waitFor(() => expect(readState()).toMatchObject({ state: 'complete', tries: 1 }), { timeout: 20_000 });
}, 60_000);

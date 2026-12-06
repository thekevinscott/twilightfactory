import { execFileSync } from 'node:child_process';
import { cpSync, createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

// #1056: "Agent process alive?" means the subagent the state file names, not the Claude Code session. A state file
// that names this session but a subagent it no longer runs loses its pid, even when no end event reached the mod.

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

test("A working state file naming a subagent this session doesn't run loses its pid; the live one keeps it", async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const cwd = gitRepo();
  cpSync(path.join(root, '.claude/agents'), path.join(cwd, '.claude/agents'), { recursive: true });
  cpSync(path.join(root, '.claude/hooks'), path.join(cwd, '.claude/hooks'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Bash(node:*)'] } }));
  const worktree = (issue: number) => {
    const dir = path.join(cwd, `.worktrees/issue-${issue}`);
    execFileSync('git', ['worktree', 'add', '-q', dir, '-b', `issue-${issue}`, 'origin/main'], { cwd });
    const stateFile = path.join(dir, '.state/agent/agent.json');
    mkdirSync(path.dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ state: 'not-started', tries: 1 }));
    return { dir, stateFile, readState: () => JSON.parse(readFileSync(stateFile, 'utf8')) };
  };
  const live = worktree(91);
  const gone = worktree(92);
  const fifo = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  execFileSync('mkfifo', [fifo]);
  const journal = createWriteStream(fifo);
  onTestFinished(() => { journal.end(); });
  // The fixture's agent runs a minute-long command after its first answer, so it stays live through the spec.
  const env = { ...proxyEnv('tf-mod/agent-request-stop', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: fifo, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  startClaude(terminal, { mod, env, cols: 160, cwd });
  journal.write(`agent: start ${JSON.stringify({ kind: 'issue', number: 91, dir: live.dir, stateFile: live.stateFile })}\n`);
  await next(({ url, body }) => url.includes('/v1/messages') && body.includes('Work on issue #91'));
  await vi.waitFor(() => expect(live.readState()).toMatchObject({ state: 'working', pid: expect.any(Number) }), { timeout: 20_000 });
  const { pid, agent } = live.readState();
  writeFileSync(gone.stateFile, JSON.stringify({ state: 'working', tries: 1, pid, agent: 'a-subagent-that-ended' }));
  await vi.waitFor(() => {
    const state = gone.readState();
    expect(state).toMatchObject({ state: 'working', tries: 1, agent: 'a-subagent-that-ended' });
    expect(state.pid).toBeUndefined();
  }, { timeout: 20_000 });
  expect(live.readState()).toMatchObject({ state: 'working', pid, agent });
}, 60_000);

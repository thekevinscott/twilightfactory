/**
 * The mod follows the loop's journal from the repository it already knows, so a `tf state` that never answers (#1209)
 * does not block agent starts (#1218).
 */
import { execFileSync } from 'node:child_process';
import { cpSync, createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const realCli = path.join(root, 'packages/twilight-factory/dist/cli.js');

// tf's mod beside a cli whose `tf pane` never answers; every other command is tf's own.
const modWithHangingState = () => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-hanging-state-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  writeFileSync(
    path.join(pkg, 'dist/cli.js'),
    `if (process.argv[2] === 'pane') { setTimeout(() => undefined, 600_000); } else { import(${JSON.stringify(realCli)}); }\n`,
  );
  return path.join(pkg, 'mod');
};

/**
 * With `tf state` hung, the mod still reads the journal and runs the agent to complete, so one stuck command cannot
 * stall every agent (#1218).
 */
test.skip("A start request in the loop's journal runs its agent while tf state never answers", async ({ terminal }) => {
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
  const env = { ...proxyEnv('tf-mod/agent-request', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: fifo, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  startClaude(terminal, { mod: modWithHangingState(), env, cols: 160, cwd });
  journal.write(`agent: start ${JSON.stringify({ kind: 'issue', number: 91, dir, stateFile, seen: '2026-12-01T00:00:00Z' })}\n`);
  await vi.waitFor(() => expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'complete' }), { timeout: 30_000 });
}, 60_000);

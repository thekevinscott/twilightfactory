/** A start request from tf's loop that Claude Code refuses shows a fixed label on the pane (#1294). */
import { execFileSync } from 'node:child_process';
import { createWriteStream, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { onTestFinished } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * A start the loop asks for that Claude Code refuses shows the same fixed label as the a key's (#1285), never the
 * hook's own text (#835, #1294).
 */
test.skip('A refused start request shows why on the pane', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  const deny = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no agents here' } };
  const hooks = { PreToolUse: [{ matcher: 'Agent', hooks: [{ type: 'command', command: `echo '${JSON.stringify(deny)}'` }] }] };
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Agent', 'Bash(node:*)'] }, hooks }));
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
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  journal.write(`agent: start ${JSON.stringify({ kind: 'issue', number: 91, dir, stateFile })}\n`);
  await expectTerminal(term.getByText('tf: no agent on #91: a hook or permission rule refused it')).toBeVisible({ timeout: 20_000 });
  await expectTerminal(term.getByText('no agents here')).notToBeVisible();
}, 60_000);

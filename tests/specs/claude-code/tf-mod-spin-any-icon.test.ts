import { execFileSync } from 'node:child_process';
import { cpSync, createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

// #995: the dot spins whenever a live agent owns the row's issue or its pull request, whatever the row's emoji.

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

// Pull request #92 closes #91. tf asks for an agent on the pull request, which leaves #91 without a robot. The fixture
// records no model answers, so the agent keeps retrying and stays at work. The spinner holds its first frame.
test('The dot spins on a row whose pull request has an agent at work, though the row shows no robot', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  cpSync(path.join(root, '.claude/agents'), path.join(cwd, '.claude/agents'), { recursive: true });
  cpSync(path.join(root, '.claude/hooks'), path.join(cwd, '.claude/hooks'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Bash(node:*)'] } }));
  const dir = path.join(cwd, '.worktrees/issue-91');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-91', 'origin/main'], { cwd });
  const stateFile = path.join(dir, '.state/pr/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'not-started', tries: 1 }));
  const fifo = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  execFileSync('mkfifo', [fifo]);
  const journal = createWriteStream(fifo);
  onTestFinished(() => { journal.end(); });
  const env = { ...proxyEnv('claude-code/spin-pr-agent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: fifo, TF_SPIN_FRAME: '0', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  journal.write(`agent: start ${JSON.stringify({ kind: 'pr', number: 92, dir, stateFile })}\n`);
  await vi.waitFor(() => expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'working' }), { timeout: 20_000 });
  await expectTerminal(term.getByText('◐ #91 Open and in review')).toBeVisible({ timeout: 20_000 });
  // The status row's robot button opens the scheduled agents (#1239); only the issue row's would mark an agent.
  const [issueRow] = term.getByText('#91 Open and in review').cells;
  expect(term.getByText('🤖').cells.filter(({ row }) => row === issueRow?.row)).toEqual([]);
}, 60_000);

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

interface Request { method: string; url: string; body: string }

const isResume = ({ method, url, body }: Request) => method === 'POST' && url.endsWith('/issues/91/comments') && body.includes('<!-- tf:resumed -->');
const isAgent = ({ url, body }: Request) => url.includes('/v1/messages') && body.includes('Work on issue #91');
const isRefresh = ({ url }: Request) => url.includes('/tests.yml/runs');

// The model starts an agent on #91 under its own description, in the session's folder, as the orchestrator does (#685).
// Every later answer fails, so the agent keeps retrying, still running, while its worktree `.worktrees/issue-91` exists.
// Default mode: auto mode would stop the Agent call at a dialog.
test('It starts no new agent in an issue worktree while an agent that names the issue is still working', async ({ terminal }) => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(path.join(cwd, '.claude/settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }));
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/follow-up-busy', requests.log), GH_TOKEN: 'gho_mod', TF_REFRESH_MS: '500' }, cols: 160, cwd });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  term.submit('work on #91');
  await expectTerminal(term.getByText('▶ Issue #91 robot icon')).toBeVisible({ timeout: 15_000 });
  execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd });
  const refreshes = requestLog(requests.log).filter(isRefresh).length;
  await vi.waitFor(() => {
    if (requestLog(requests.log).filter(isRefresh).length < refreshes + 4) { throw new Error('too few refreshes'); }
  }, { timeout: 20_000 });
  expect(requestLog(requests.log).filter(isResume)).toEqual([]);
  expect(requestLog(requests.log).filter(isAgent)).toEqual([]);
}, 60_000);

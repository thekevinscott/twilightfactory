import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { isGithubWrite, startReadOnly } from '../../claude-code.ts';

// Each refresh the mod could start an agent on; a session that isn't the active one starts none (#625).
// tf-mod/read-only-spec-review is spec-reviewer/merged with pr-pane/recent's state, so the status row shows read-only.

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const isStateRead = ({ method, url }: { method: string; url: string }) => method === 'GET' && url.includes('/actions/workflows/tests.yml/runs');

// Three more refreshes, every one of which would have started the agent in the active session.
const afterRefreshes = async (log: string) => {
  const seen = requestLog(log).filter(isStateRead).length;
  await vi.waitFor(() => {
    if (requestLog(log).filter(isStateRead).length < seen + 3) { throw new Error('too few refreshes'); }
  }, { timeout: 20_000 });
};

const toModel = (text: string) => (log: string) => requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && body.includes(text));

const worktrees = (cwd: string) => (existsSync(path.join(cwd, '.worktrees')) ? readdirSync(path.join(cwd, '.worktrees')) : []);

test('With [agents] auto on, a read-only session starts no agent on a ready issue', async ({ terminal }) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[agents]\nauto = true\nmax_running = 1\n');
  const { log } = await startReadOnly(terminal, { mod, fixture: 'pr-pane/recent', cwd, env: { TF_REFRESH_MS: '500' } });
  await afterRefreshes(log);
  expect(toModel('Work on issue #')(log)).toEqual([]);
  expect(worktrees(cwd)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

test('A read-only session starts no new agent in an issue worktree whose agent stopped, and counts none', async ({ terminal }) => {
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd });
  const { log } = await startReadOnly(terminal, { mod, fixture: 'tf-mod/follow-up', cwd, env: { TF_REFRESH_MS: '500' } });
  await afterRefreshes(log);
  expect(toModel('Work on issue #91')(log)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

test('A read-only session neither claims nor reviews a merged pull request that edits a spec', async ({ terminal }) => {
  const { log } = await startReadOnly(terminal, { mod, fixture: 'tf-mod/read-only-spec-review', env: { TF_REFRESH_MS: '500' } });
  await afterRefreshes(log);
  expect(toModel('merged')(log).filter(({ body }) => body.includes('Pull request #5'))).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

test('A read-only session neither marks nor resolves a conflicting pull request', async ({ terminal }) => {
  const { log } = await startReadOnly(terminal, { mod, fixture: 'tf-mod/conflicted', env: { TF_REFRESH_MS: '500' } });
  await afterRefreshes(log);
  expect(toModel('conflicts with its base')(log)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

test('A read-only session starts no red fixer and adds no worktree when a run on main fails', async ({ terminal }) => {
  const { log, cwd } = await startReadOnly(terminal, { mod, fixture: 'red-fixer/red', env: { TF_REFRESH_MS: '500' } });
  await afterRefreshes(log);
  expect(toModel('Main is red.')(log)).toEqual([]);
  expect(worktrees(cwd)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

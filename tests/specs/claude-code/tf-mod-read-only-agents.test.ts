import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { isGithubWrite, loopJournal, startReadOnly } from '../../claude-code.ts';

// Each refresh the mod could start an agent on; a session that isn't the active one starts none (#625).

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const isStateRead = ({ method, url }: { method: string; url: string }) => method === 'GET' && url.includes('/actions/workflows/tests.yml/runs');

// Three more refreshes, every one of which would have started the agent in the active session. The mod reads GitHub
// when the loop's journal says it changed (#749).
const afterRefreshes = (journal: ReturnType<typeof loopJournal>, log: string) => journal.refreshes(() => requestLog(log).filter(isStateRead).length, 3);

const toModel = (text: string) => (log: string) => requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && body.includes(text));

const worktrees = (cwd: string) => (existsSync(path.join(cwd, '.worktrees')) ? readdirSync(path.join(cwd, '.worktrees')) : []);

test('With [agents] auto on, a read-only session starts no agent on a ready issue', async ({ terminal }) => {
  const journal = loopJournal();
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[agents]\nauto = true\nmax_running = 1\n');
  const { log } = await startReadOnly(terminal, { mod, fixture: 'pr-pane/recent', cwd, env: { TF_JOURNAL: journal.file } });
  await afterRefreshes(journal, log);
  expect(toModel('Work on issue #')(log)).toEqual([]);
  expect(worktrees(cwd)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

test('A read-only session starts no new agent in an issue worktree whose agent stopped, and counts none', async ({ terminal }) => {
  const journal = loopJournal();
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd });
  const { log } = await startReadOnly(terminal, { mod, fixture: 'tf-mod/follow-up', cwd, env: { TF_JOURNAL: journal.file } });
  await afterRefreshes(journal, log);
  expect(toModel('Work on issue #91')(log)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

test('A read-only session neither marks nor resolves a conflicting pull request', async ({ terminal }) => {
  const journal = loopJournal();
  const { log } = await startReadOnly(terminal, { mod, fixture: 'tf-mod/conflicted', env: { TF_JOURNAL: journal.file } });
  await afterRefreshes(journal, log);
  expect(toModel('conflicts with its base')(log)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

test('A read-only session starts no red fixer and adds no worktree when a run on main fails', async ({ terminal }) => {
  const journal = loopJournal();
  const { log, cwd } = await startReadOnly(terminal, { mod, fixture: 'red-fixer/red', env: { TF_JOURNAL: journal.file } });
  await afterRefreshes(journal, log);
  expect(toModel('Main is red.')(log)).toEqual([]);
  expect(worktrees(cwd)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

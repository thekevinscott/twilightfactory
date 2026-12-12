/**
 * Each refresh the mod could start an agent on; a session that isn't the active one starts none (#625).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { clockTicks, isGithubWrite, loopJournal, startReadOnly } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// Three more refreshes, every one of which would have started the agent in the active session. The mod reads GitHub
// when the loop's journal says it changed (#749), through the loop (#1158), so a refresh is counted by its start of the loop.
const afterRefreshes = (journal: ReturnType<typeof loopJournal>, systemd: string) => journal.refreshes(() => clockTicks(systemd), 3);

const toModel = (text: string) => (log: string) => requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && body.includes(text));

const worktrees = (cwd: string) => (existsSync(path.join(cwd, '.worktrees')) ? readdirSync(path.join(cwd, '.worktrees')) : []);

/**
 * Issue #91 has a worktree with no agent running, which the active session would restart. After three refreshes there is
 * no model call for it and no GitHub write.
 */
test.skip('A read-only session starts no new agent in an issue worktree whose agent stopped, and counts none', async ({ terminal }) => {
  const journal = loopJournal();
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd });
  const { log, systemd } = await startReadOnly(terminal, { mod, fixture: 'tf-mod/follow-up', cwd, env: { TF_JOURNAL: journal.file } });
  await afterRefreshes(journal, systemd);
  expect(toModel('Work on issue #91')(log)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

/**
 * The active session would start a conflict resolver on this pull request. A read-only one sends no resolver prompt and
 * writes nothing to GitHub.
 */
test.skip('A read-only session neither marks nor resolves a conflicting pull request', async ({ terminal }) => {
  const journal = loopJournal();
  const { log, systemd } = await startReadOnly(terminal, { mod, fixture: 'tf-mod/conflicted', env: { TF_JOURNAL: journal.file } });
  await afterRefreshes(journal, systemd);
  expect(toModel('conflicts with its base')(log)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

/** A failing run on main once started a fixer. A read-only session must not start one, nor add a worktree for it. */
test.skip('A read-only session starts no red fixer and adds no worktree when a run on main fails', async ({ terminal }) => {
  const journal = loopJournal();
  const { log, cwd, systemd } = await startReadOnly(terminal, { mod, fixture: 'red-fixer/red', env: { TF_JOURNAL: journal.file } });
  await afterRefreshes(journal, systemd);
  expect(toModel('Main is red.')(log)).toEqual([]);
  expect(worktrees(cwd)).toEqual([]);
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

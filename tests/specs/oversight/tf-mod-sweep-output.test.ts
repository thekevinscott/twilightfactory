/**
 * A worktree sweep notice shows tf's fixed reason in the chat; git's output goes to the pane's error rows (#852).
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const startWith = async (terminal: Parameters<typeof startClaude>[0], lines: string[]) => {
  const { log } = await proxyRequests();
  const journal = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  writeFileSync(journal, [...lines, ''].join('\n'));
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal };
  return startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
};

const rowOf = (term: Awaited<ReturnType<typeof startWith>>, text: string) => term.getByText(text).cells[0]?.row ?? -1;

/** When git fails to remove a merged worktree, the chat gets `git failed` and git's own text shows only under ERROR. */
test.skip("It shows git's reason a worktree was kept only in the pane's error rows", async ({ terminal }) => {
  const term = await startWith(terminal, ['main: STOP', 'notice: old merged into main: kept .worktrees/old: git failed: fatal: cannot remove GIT_SAYS_THIS']);
  await expectTerminal(term.getByText('tf: old merged into main: kept .worktrees/old: git failed')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('GIT_SAYS_THIS')).toBeVisible({ timeout: 15_000 });
  expect(rowOf(term, 'GIT_SAYS_THIS')).toBeGreaterThanOrEqual(rowOf(term, 'ERROR'));
  expect(term.getByText('git failed: fatal').cells).toEqual([]);
});

/** A reason in tf's own words, such as unpushed commits, stays whole in the chat and raises no error. */
test.skip("It keeps tf's own reason a worktree was kept in the chat", async ({ terminal }) => {
  const term = await startWith(terminal, ['main: STOP', 'notice: old merged into main: kept .worktrees/old: unpushed commits']);
  await expectTerminal(term.getByText('tf: old merged into main: kept .worktrees/old: unpushed commits')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('ERROR')).notToBeVisible();
});

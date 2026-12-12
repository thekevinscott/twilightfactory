/**
 * The loop forgets which notices it printed when it restarts on new code, so it prints the same kept-worktree notices
 * again after each merge to main. The mod shows each chat notice once, whatever the loop repeats (#2237).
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

const KEPT = 'notice: issue-719 merged into main: kept .worktrees/issue-719: uncommitted changes';

/**
 * Two loop runs, split by the restart line, each print the same kept-worktree notice. A last notice marks the end of
 * the journal, so the spec counts once the mod has read it all.
 */
test.skip('A loop restart does not post the same notice into the chat again', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  writeFileSync(journal, ['main: STOP', KEPT, 'tf: exiting: its code changed', 'main: STOP', KEPT, 'notice: pulled main to abc1234', ''].join('\n'));
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText('tf: pulled main to abc1234')).toBeVisible({ timeout: 15_000 });
  const lines = term.getBuffer().map(row => row.join(''));
  expect(lines.filter(line => line.includes('kept .worktrees/issue-719')).length).toBe(1);
});

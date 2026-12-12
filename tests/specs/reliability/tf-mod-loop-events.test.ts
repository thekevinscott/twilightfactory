/**
 * The pane refreshes on the loop's journal, not on a timer, so it shows changes as tf sees them (#670).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * The refresh clock is set to ten minutes, so only the journal line can make the pane show #41 merged. The journal is a
 * pipe that the stub journalctl prints from as the spec writes to it.
 */
test.skip("The pane refreshes when tf's loop says GitHub changed, not on its clock", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  execFileSync('mkfifo', [journal]);
  const env = { ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal, TF_REFRESH_MS: '600000' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  proxyEnv('pr-pane/fading-merged', log);
  await writeFile(journal, 'changed: issues\n');
  await expectTerminal(term.getByText(/✅ +● #41 Merges second/)).toBeVisible({ timeout: 10_000 });
}, 40_000);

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

// The refresh clock is ten minutes, so only the loop's journal can make the pane show the merge (#670). The journal is
// a pipe: the stub journalctl prints what the spec writes to it once the spec writes it.
test("The pane refreshes when tf's loop says GitHub changed, not on its clock", async ({ terminal }) => {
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

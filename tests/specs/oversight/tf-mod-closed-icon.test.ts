/** The icon a closed issue fades out with tells a fix from a close without one (#914). */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { claudeVersion, loopJournal, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/** #41 closes as completed and #40 as not planned, both at once, so each row must take its own reason (#914). */
test.skip('An issue closed without a fix fades with 🚫, a fixed one with ✅', async ({ terminal }) => {
  const journal = loopJournal();
  const env = { TF_JOURNAL: journal.file, TF_FADE_HOLD_MS: '8000', TF_FADE_MS: '1000' };
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_mod', ...env }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#40 Merges first/)).toBeVisible({ timeout: 15_000 });
  proxyEnv('pr-pane/fading-closed', log);
  journal.write('changed: issues');
  await expectTerminal(term.getByText(/✅ +● #41 Merges second/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/🚫 +● #40 Merges first/)).toBeVisible();
}, 40_000);

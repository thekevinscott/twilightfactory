/** A closed issue's fading row survives a stale read of GitHub (#715). */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, clockTicks, loopJournal, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * #41 closes, then a lagging read of GitHub lists it open again while its row still fades; the row must not flip back.
 * The loop's journal says GitHub changed before each read (#715, #749).
 */
test.skip('A completed issue keeps its ✅ while it fades, even when a stale read lists it open again', async ({ terminal }) => {
  const journal = loopJournal();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { TF_JOURNAL: journal.file, TF_FADE_HOLD_MS: '8000', TF_FADE_MS: '1000', TF_SYSTEMD_LOG: systemd, TF_REFRESH_MS: '300' };
  const { log } = await proxyRequests();
  const stateReads = () => requestLog(loopLog(log)).filter(({ url }) => url.includes('/actions/workflows/tests.yml/runs')).length;
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_mod', ...env }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  proxyEnv('pr-pane/fading-merged', log);
  journal.write('changed: issues');
  await expectTerminal(term.getByText(/✅ +● #41 Merges second/)).toBeVisible({ timeout: 15_000 });
  proxyEnv('pr-pane/fading', log);
  await journal.refreshes(stateReads, 2);
  // Two more clock ticks: the mod's refresh for the last change has ended and drawn.
  const ticked = clockTicks(systemd);
  await expect.poll(() => clockTicks(systemd), { timeout: 15_000 }).toBeGreaterThan(ticked + 1);
  expect(term.getByText(/✅ +● #41 Merges second/).cells.length).toBeGreaterThan(0);
}, 40_000);

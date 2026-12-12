/** The mod's refresh clock costs no GitHub reads (#749). */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { clockTicks, loopJournal, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const githubReads = (log: string) => requestLog(loopLog(log)).filter(({ url }) => url.includes('api.github.com')).length;

/**
 * The clock still restarts tf's loop, but GitHub is read only when the loop's journal says something changed, which
 * keeps the shared rate limit for real work (#749).
 */
test.skip("The mod's clock reads nothing from GitHub; a changed line in the loop's journal refreshes the pane", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = loopJournal();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal.file, TF_SYSTEMD_LOG: systemd, TF_REFRESH_MS: '300' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  const ticked = clockTicks(systemd);
  await expect.poll(() => clockTicks(systemd), { timeout: 15_000 }).toBeGreaterThan(ticked + 1);
  const reads = githubReads(log);
  const later = clockTicks(systemd);
  await expect.poll(() => clockTicks(systemd), { timeout: 15_000 }).toBeGreaterThan(later + 3);
  expect(githubReads(log)).toBe(reads);
  proxyEnv('pr-pane/fading-merged', log);
  journal.write('changed: issues');
  await expectTerminal(term.getByText(/✅ +● #41 Merges second/)).toBeVisible({ timeout: 10_000 });
}, 60_000);

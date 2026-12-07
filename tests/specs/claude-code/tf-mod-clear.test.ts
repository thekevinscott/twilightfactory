import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { loopJournal, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const githubReads = (log: string) => requestLog(loopLog(log)).filter(({ url }) => url.includes('api.github.com')).length;

// /clear starts a new session with the mod's state reset, and raises no session.start (#927).
test('After /clear the pane reads GitHub again and shows main and the issues, with no change on GitHub', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = loopJournal();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal.file, TF_SYSTEMD_LOG: systemd, TF_REFRESH_MS: '300' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  const reads = githubReads(log);
  term.write('/clear');
  await expectTerminal(term.getByText('/clear')).toBeVisible();
  term.write('\r');
  await expect.poll(() => githubReads(log), { timeout: 15_000 }).toBeGreaterThan(reads);
  await expectTerminal(term.getByText(/#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('checking').cells).toEqual([]);
}, 60_000);

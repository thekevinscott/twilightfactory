/**
 * The status row stays short while agents run, since agents show on their issue rows (#696).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { clockTicks, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * The model's first answers start six agents at once; every later one fails, so each keeps retrying, still running. Agents
 * show as a robot on their issue rows (#659), so the first row holds only status, review and release, as tf's does (#711).
 */
test.skip('With agents running, the status row holds only status, review and release', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(path.join(cwd, '.claude/settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }));
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { ...proxyEnv('tf-mod/many-agents', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: systemd, TF_REFRESH_MS: '300' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  term.submit('work on #671 #685 #687 #670 #673');
  await expectTerminal(term.getByText('Work issue #673 in its worktree')).toBeVisible({ timeout: 15_000 });
  // The mod reads the session's agents every 500 ms; three more clock ticks of 300 ms take it past a read.
  const ticked = clockTicks(systemd);
  await expect.poll(() => clockTicks(systemd), { timeout: 15_000 }).toBeGreaterThan(ticked + 2);
  await expectTerminal(term.getByText(/tests running \(plain\) +review +release\b/)).toBeVisible();
  expect(term.getByText('▶').cells).toEqual([]);
});

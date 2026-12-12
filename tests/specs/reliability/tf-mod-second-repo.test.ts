/**
 * The mod works in any repository, not only tf's own (#1118).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * Started in a checkout of thekevinbot/sample-repo, the mod names the loop's unit after that repo, runs it there, and
 * sends no request about thekevinscott/twilightfactory (#1118).
 */
test.skip("It shows the repository's main and issues, and starts the loop in its checkout", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const cwd = gitRepo('thekevinbot/sample-repo');
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/sample-repo', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: systemd }, cols: 160, cwd });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible();
  const loop = () => systemdCalls(systemd).find(call => call.some(arg => arg.startsWith('--unit=tf-run-'))) ?? [];
  await expect.poll(loop, { timeout: 15_000 }).toContain('--unit=tf-run-thekevinbot-sample-repo');
  expect(loop()).toContain(`--working-directory=${cwd}`);
  expect(
    requestLog(log)
      .map(({ url }) => url)
      .filter(url => url.includes('thekevinscott/twilightfactory')),
  ).toEqual([]);
});

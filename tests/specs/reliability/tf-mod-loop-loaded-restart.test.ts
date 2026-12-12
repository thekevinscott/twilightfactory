/**
 * A loop unit that stays loaded still gets the restart settings a newer mod asks for (#1313).
 */
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * A session's unit keeps the loop's unit loaded, so systemd-run refuses the name and the loop would start as its unit was
 * first made (#1313). The mod writes the settings as a drop-in and reloads systemd before the start.
 */
test.skip('It gives a loaded loop unit the restart settings before starting it', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const runtime = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: systemd, TF_LOOP_LOADED: '1', XDG_RUNTIME_DIR: runtime };
  startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  const start = ['--user', 'start', 'tf-run-thekevinscott-twilightfactory.service'];
  await expect.poll(() => systemdCalls(systemd), { timeout: 15_000 }).toContainEqual(start);
  const dropIn = path.join(runtime, 'systemd/user/tf-run-thekevinscott-twilightfactory.service.d/restart.conf');
  expect(existsSync(dropIn) ? readFileSync(dropIn, 'utf8') : '').toMatch(/^\[Service\]\nRestart=on-success\nRestartSec=1\n/);
  const calls = systemdCalls(systemd).map(call => call.join(' '));
  const reload = calls.indexOf('--user daemon-reload');
  expect(reload).toBeGreaterThanOrEqual(0);
  expect(reload).toBeLessThan(calls.indexOf(start.join(' ')));
});

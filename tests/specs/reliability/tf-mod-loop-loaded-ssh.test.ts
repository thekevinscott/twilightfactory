/**
 * A loop unit that stays loaded keeps the session's SSH command across systemd's restarts (#1404).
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
 * A loaded unit made without the key starts with the user manager's copy, which the mod unsets after, so systemd's restart
 * on new code ran the loop with no key (#1404). A drop-in on the unit keeps the key.
 */
test.skip("It gives a loaded loop unit the session's SSH command, so systemd's restart on new code keeps it", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const runtime = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const env = {
    ...proxyEnv('pr-pane/recent', log),
    GH_TOKEN: 'gho_mod',
    GIT_SSH_COMMAND: 'ssh -i /robot',
    TF_SYSTEMD_LOG: systemd,
    TF_LOOP_LOADED: '1',
    XDG_RUNTIME_DIR: runtime,
  };
  startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  const start = ['--user', 'start', 'tf-run-thekevinscott-twilightfactory.service'];
  await expect.poll(() => systemdCalls(systemd), { timeout: 15_000 }).toContainEqual(start);
  const dropIn = path.join(runtime, 'systemd/user/tf-run-thekevinscott-twilightfactory.service.d/ssh.conf');
  expect(existsSync(dropIn) ? readFileSync(dropIn, 'utf8') : '').toBe(['[Service]', 'Environment="GIT_SSH_COMMAND=ssh -i /robot"', ''].join('\n'));
  const calls = systemdCalls(systemd).map(call => call.join(' '));
  const reload = calls.lastIndexOf('--user daemon-reload');
  expect(reload).toBeGreaterThanOrEqual(0);
  expect(reload).toBeLessThan(calls.indexOf(start.join(' ')));
});

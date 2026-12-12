/**
 * The mod starts tf's loop again when its unit exited but systemd still holds it loaded (#698).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * `tf run` exits when its code changes (#597). A session's unit still wants the loop's unit, so systemd keeps it loaded
 * and systemd-run refuses the name (#698); `systemctl start` is the way back.
 */
test.skip("It starts tf's loop again when its unit exited but stays loaded", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: systemd, TF_LOOP_LOADED: '1' };
  startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expect.poll(() => systemdCalls(systemd), { timeout: 15_000 }).toContainEqual(['--user', 'start', 'tf-run-thekevinscott-twilightfactory.service']);
});

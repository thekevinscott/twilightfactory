/**
 * The session's SSH command goes on the loop's unit itself, so it survives systemd's restarts (#1328).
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
 * systemd starts the loop again on new code after the mod has unset the user manager's copy (#1328). Only a `--setenv` on
 * the unit carries the key through that.
 */
test.skip("It puts the session's SSH command on tf's loop's unit, so the loop keeps it when systemd starts it again on new code", async ({ terminal }) => {
  const calls = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', GIT_SSH_COMMAND: 'ssh -i /robot', TF_SYSTEMD_LOG: calls };
  startClaude(terminal, { mod, env, cwd: gitRepo() });
  const loopUnit = () =>
    systemdCalls(calls)
      .filter(call => call[1] === '--collect' && call.includes('--unit=tf-run-thekevinscott-twilightfactory'))
      .map(call => call.filter(arg => arg.startsWith('--setenv=')))
      .at(0);
  await expect.poll(loopUnit, { timeout: 15_000 }).toEqual(['--setenv=GH_TOKEN', '--setenv=GIT_SSH_COMMAND']);
});

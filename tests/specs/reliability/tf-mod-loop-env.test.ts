/**
 * The mod hands the session's GIT_SSH_COMMAND to tf's loop, which pulls main over the remote's SSH URL (#689).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The loop pulls main over the remote's SSH URL, so it needs the session's SSH command (#689). A unit that stays
// loaded keeps the environment it was made with (#698), so the command goes through the user manager for the start.
const startWithSsh = async (terminal: Parameters<typeof startClaude>[0], loaded: boolean) => {
  const calls = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const { log } = await proxyRequests();
  const env = {
    ...proxyEnv('pr-pane/recent', log),
    GH_TOKEN: 'gho_mod',
    GIT_SSH_COMMAND: 'ssh -i /robot',
    TF_SYSTEMD_LOG: calls,
    ...(loaded ? { TF_LOOP_LOADED: '1' } : {}),
  };
  startClaude(terminal, { mod, env, cwd: gitRepo() });
  const sequence = () =>
    systemdCalls(calls)
      .filter(call => call.includes('--unit=tf-run-thekevinscott-twilightfactory') || ['start', 'set-environment', 'unset-environment'].includes(call[1] ?? ''))
      .map(call => (call[1] === '--collect' ? 'systemd-run' : call.slice(1).join(' ')));
  return { sequence };
};

/** The command goes into the user manager's environment for the start, then out again, so the new unit picks it up. */
test.skip("It gives tf's loop the session's SSH command when it makes the loop's unit, so the loop can pull main", async ({ terminal }) => {
  const { sequence } = await startWithSsh(terminal, false);
  await expect
    .poll(sequence, { timeout: 15_000 })
    .toEqual(['set-environment GIT_SSH_COMMAND=ssh -i /robot', 'systemd-run', 'unset-environment GIT_SSH_COMMAND']);
});

/**
 * A unit that stays loaded keeps the environment it was made with (#698), so the mod sets the command before `systemctl
 * start` too.
 */
test.skip("It gives tf's loop the session's SSH command when it starts a loaded unit again, so the loop can pull main", async ({ terminal }) => {
  const { sequence } = await startWithSsh(terminal, true);
  await expect
    .poll(sequence, { timeout: 15_000 })
    .toEqual([
      'set-environment GIT_SSH_COMMAND=ssh -i /robot',
      'systemd-run',
      'start tf-run-thekevinscott-twilightfactory.service',
      'unset-environment GIT_SSH_COMMAND',
    ]);
});

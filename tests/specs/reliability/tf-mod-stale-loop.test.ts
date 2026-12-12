/**
 * The mod restarts a loop that runs older code than the build on disk (#658).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// A loop started before tf's code was last built runs the old code, and one from before it exited on new code
// never stops on its own (#658). `started` is when the stub systemctl says the loop's unit started, in Unix seconds.
const startWithLoop = async (terminal: Parameters<typeof startClaude>[0], started: number) => {
  const { log } = await proxyRequests();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: systemd, TF_LOOP_STARTED: String(started) };
  startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  return {
    runs: () => systemdCalls(systemd).filter(call => call.includes('--unit=tf-run-thekevinscott-twilightfactory')),
    stops: () => systemdCalls(systemd).filter(call => call[1] === 'stop'),
  };
};

/**
 * A loop started before tf's code was last built runs the old code, and one from before it exited on new code never stops
 * on its own (#658). The stub says the unit started at second 1, so the mod stops it once.
 */
test.skip("It stops tf's loop when the loop started before tf's code was built, so it starts again on the new code", async ({ terminal }) => {
  const { runs, stops } = await startWithLoop(terminal, 1);
  await expect.poll(runs, { timeout: 15_000 }).not.toEqual([]);
  expect(stops()).toEqual([['--user', 'stop', 'tf-run-thekevinscott-twilightfactory.service']]);
});

/** A loop newer than the build is left alone, so the mod doesn't restart a healthy loop on every session. */
test.skip("It leaves tf's loop running when the loop started after tf's code was built", async ({ terminal }) => {
  const { runs, stops } = await startWithLoop(terminal, Math.floor(Date.now() / 1000) + 3600);
  await expect.poll(runs, { timeout: 15_000 }).not.toEqual([]);
  expect(stops()).toEqual([]);
});

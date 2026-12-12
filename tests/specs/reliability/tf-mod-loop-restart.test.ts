/**
 * `tf run` exits when its code changes after a merge, and comes back seconds later (#1278). The pane treats that gap as
 * a restart, not a crash.
 */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { loopJournal, startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const realCli = path.join(path.dirname(mod), 'dist/cli.js');

// A tf whose `tf pane` answers as the loop's does once `down` exists: the loop is gone.
const tfWithLoop = () => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-loop-restart-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  const down = path.join(pkg, 'down');
  writeFileSync(
    path.join(pkg, 'dist/cli.js'),
    `import { existsSync } from 'node:fs';\nif (process.argv[2] === 'pane' && existsSync(${JSON.stringify(down)})) { throw new Error("tf's loop did not answer: start it with \`tf run\`"); }\nimport(${JSON.stringify(realCli)});\n`,
  );
  return { pkg, down };
};

/**
 * `tf state` fails while the loop is gone. The pane says tf is restarting and keeps the last issue list instead of showing
 * an error.
 */
test.skip('It shows a loop that exited on new code as restarting, not as an error, and keeps the last issues', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const { pkg, down } = tfWithLoop();
  const journal = loopJournal();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal.file, TF_REFRESH_MS: '500' };
  const term = startClaude(terminal, { mod: path.join(pkg, 'mod'), env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#\d+ /)).toBeVisible({ timeout: 15_000 });
  writeFileSync(down, '');
  journal.write('tf: exiting: its code changed');
  journal.write('changed: issues');
  await expectTerminal(term.getByText('tf restarting')).toBeVisible({ timeout: 10_000 });
  await expectTerminal(term.getByText('did not answer')).notToBeVisible();
  await expectTerminal(term.getByText('ERROR')).notToBeVisible();
  await expectTerminal(term.getByText(/#\d+ /)).toBeVisible();
}, 40_000);

/** The loop's unit restarts on a clean exit after one second, so a code change costs seconds, not a manual restart. */
test.skip("It has systemd start tf's loop again as soon as it exits on new code", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: systemd };
  startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expect
    .poll(() => systemdCalls(systemd).find(call => call.includes('--unit=tf-run-thekevinscott-twilightfactory')), { timeout: 15_000 })
    .toEqual(expect.arrayContaining(['--property=Restart=on-success', '--property=RestartSec=1']));
});

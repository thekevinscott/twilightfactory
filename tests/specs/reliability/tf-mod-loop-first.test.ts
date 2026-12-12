/**
 * The mod starts tf's loop before it asks `tf state` for anything (#724).
 */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// tf's mod next to a build whose `tf state` never answers.
const silentTf = () => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-silent-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  writeFileSync(path.join(pkg, 'dist/cli.js'), 'setInterval(() => undefined, 1000);\n');
  return path.join(pkg, 'mod');
};

/**
 * With a `tf state` that never answers, the loop's unit still starts. Waiting on state first left a stopped loop stopped
 * (#724).
 */
test.skip("It starts tf's loop without waiting on tf's state", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: systemd };
  startClaude(terminal, { mod: silentTf(), env, cols: 160, cwd: gitRepo() });
  await expect
    .poll(() => systemdCalls(systemd).map(call => call.find(arg => arg.startsWith('--unit=tf-run-'))), { timeout: 15_000 })
    .toContain('--unit=tf-run-thekevinscott-twilightfactory');
});

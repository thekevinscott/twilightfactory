/**
 * The mod passes the bot's git identity and signing config to tf's loop (#1905, #1910).
 */
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const identity = {
  GIT_AUTHOR_NAME: 'bot',
  GIT_AUTHOR_EMAIL: 'bot@example.com',
  GIT_COMMITTER_NAME: 'bot',
  GIT_COMMITTER_EMAIL: 'bot@example.com',
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'user.signingkey',
  GIT_CONFIG_VALUE_0: '/robot.pub',
  GIT_CONFIG_KEY_1: 'commit.gpgsign',
  GIT_CONFIG_VALUE_1: 'true',
};

/**
 * The loop builds the train's merge commits itself. Without the bot's identity and signing config, git falls back to
 * Kevin's global config, cannot sign, and every build fails (#1905, #1910).
 */
test.skip("It gives tf's loop the session's git identity and signing config, so the loop can sign the train's merge commits", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const runtime = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const env = {
    ...proxyEnv('pr-pane/recent', log),
    GH_TOKEN: 'gho_mod',
    GIT_SSH_COMMAND: 'ssh -i /robot',
    TF_SYSTEMD_LOG: systemd,
    XDG_RUNTIME_DIR: runtime,
    ...identity,
  };
  startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  const loopUnit = () =>
    systemdCalls(systemd)
      .filter(call => call[1] === '--collect' && call.includes('--unit=tf-run-thekevinscott-twilightfactory'))
      .map(call => call.filter(arg => arg.startsWith('--setenv=')))
      .at(0);
  await expect
    .poll(loopUnit, { timeout: 15_000 })
    .toEqual(['--setenv=GH_TOKEN', '--setenv=GIT_SSH_COMMAND', ...Object.keys(identity).map(name => `--setenv=${name}`)]);
  const dropIn = path.join(runtime, 'systemd/user/tf-run-thekevinscott-twilightfactory.service.d/git-identity.conf');
  expect(existsSync(dropIn) ? readFileSync(dropIn, 'utf8') : '').toBe(
    ['[Service]', ...Object.entries(identity).map(([name, value]) => `Environment="${name}=${value}"`), ''].join('\n'),
  );
});

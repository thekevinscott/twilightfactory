/** Agents the mod starts sign commits with the bot's key, never Kevin's (#197). */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const script = (file: string, body: string) => {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};

/**
 * Agents signed with Kevin's own GPG key, and its passphrase prompt opened in the pane. Kevin's global config signs
 * with gpg; the bot identity's GIT_CONFIG_* sign with its SSH key. Each signer logs its arguments, and the fake model
 * has the agent commit, then wait a minute (#197).
 */
test.skip('An agent the mod starts signs its commits with the bot key from GIT_CONFIG_*, never Kevin’s', async ({ terminal }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-signing-'));
  const kevinLog = path.join(dir, 'kevin.log');
  const botLog = path.join(dir, 'bot.log');
  const kevinGpg = script(path.join(dir, 'kevin-gpg'), `printf '%s\\n' "$@" >> ${kevinLog}; exit 1`);
  const botSigner = script(path.join(dir, 'bot-signer'), `printf '%s\\n' "$@" >> ${botLog}; for last; do :; done; printf 'bot-signature' > "$last.sig"`);
  const robot = path.join(dir, 'robot.pub');
  writeFileSync(robot, 'ssh-ed25519 AAAA robot\n');
  const kevinConfig = path.join(dir, 'gitconfig');
  writeFileSync(
    kevinConfig,
    `[user]\n\tname = Kevin\n\temail = kevin@example.com\n\tsigningkey = KEVIN\n[gpg]\n\tprogram = ${kevinGpg}\n[commit]\n\tgpgsign = true\n`,
  );

  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(
    path.join(cwd, '.claude/settings.json'),
    JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Bash(git commit:*)', 'Bash(sleep:*)'] } }),
  );
  const env = {
    ...proxyEnv('claude-code/agent-signing', log),
    GH_TOKEN: 'gho_mod',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    GIT_CONFIG_GLOBAL: kevinConfig,
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'gpg.format',
    GIT_CONFIG_VALUE_0: 'ssh',
    GIT_CONFIG_KEY_1: 'user.signingkey',
    GIT_CONFIG_VALUE_1: robot,
    GIT_CONFIG_KEY_2: 'gpg.ssh.program',
    GIT_CONFIG_VALUE_2: botSigner,
  };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('a');

  const worktree = path.join(cwd, '.worktrees/issue-91');
  const head = () => (existsSync(worktree) ? execFileSync('git', ['cat-file', 'commit', 'HEAD'], { cwd: worktree, encoding: 'utf8' }) : '');
  await expect.poll(head, { timeout: 30_000 }).toContain('gpgsig bot-signature');
  expect(readFileSync(botLog, 'utf8').split('\n')).toEqual(expect.arrayContaining(['-f', robot]));
  expect(existsSync(kevinLog)).toBe(false);
}, 60_000);

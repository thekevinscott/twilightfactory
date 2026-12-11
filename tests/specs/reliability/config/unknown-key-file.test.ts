/** Warnings about the local config file, `.twilightfactory.local.toml`, which layers over the shared one (#1904). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'curtaincall/vitest';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const repoWith = (files: Record<string, string>) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-config-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  for (const [file, body] of Object.entries(files)) {
    writeFileSync(path.join(repo, file), body);
  }
  mkdirSync(path.join(repo, 'src'));
  return path.join(repo, 'src');
};

/** The warning names the file that holds the bad key, so Kevin knows which of the two to edit. */
test('An unknown key in the local config file names the local file in its warning', async ({ terminal }) => {
  const cwd = repoWith({ '.twilightfactory.toml': 'poll_ms = 60000\n', '.twilightfactory.local.toml': 'colour = "blue"\n' });
  await waitForStatus(
    (await startTf(terminal, { fixture: 'state/tests-due', cwd, cols: 160, env: { GH_TOKEN: 'gho_footer' } })).term,
    /🔵\s+tests due · ⚠ \.twilightfactory\.local\.toml: unknown key colour/,
  );
});

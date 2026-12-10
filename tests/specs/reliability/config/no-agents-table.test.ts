/** The retired `[agents]` config table (#810). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'curtaincall/vitest';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const repoWith = (config: string) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-config-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  writeFileSync(path.join(repo, '.twilightfactory.toml'), config);
  mkdirSync(path.join(repo, 'src'));
  return path.join(repo, 'src');
};

/** Auto mode is gone (#810), so its `[agents]` table is a key tf no longer knows and gets the usual unknown-key warning. */
test('An [agents] table shows the unknown-key warning', async ({ terminal }) => {
  const cwd = repoWith('[agents]\nauto = true\nmax_running = 1\n');
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', cwd, cols: 160, env: { GH_TOKEN: 'gho_footer' } });
  await waitForStatus(term, /🔵\s+tests due · ⚠ \.twilightfactory\.toml: unknown key agents/);
});

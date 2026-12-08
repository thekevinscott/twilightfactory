import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'curtaincall/vitest';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// tf starts in a subdirectory, so the file is found at the repo root, not the cwd.
const repoWith = (config?: string) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-config-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  if (config !== undefined) {
    writeFileSync(path.join(repo, '.twilightfactory.toml'), config);
  }
  mkdirSync(path.join(repo, 'src'));
  return path.join(repo, 'src');
};

const shows = async (terminal, cwd: string, status: RegExp) =>
  waitForStatus((await startTf(terminal, { fixture: 'state/tests-due', cwd, cols: 160, env: { GH_TOKEN: 'gho_footer' } })).term, status);

test('Without a config file tf shows its state as before', ({ terminal }) => shows(terminal, repoWith(), /🔵\s+tests due/));

test('An empty config file changes nothing', ({ terminal }) => shows(terminal, repoWith(''), /🔵\s+tests due/));

test('An unknown key shows a warning naming the key and tf carries on', ({ terminal }) =>
  shows(terminal, repoWith('colour = "blue"\n'), /🔵\s+tests due · ⚠ \.twilightfactory\.toml: unknown key colour/));

test('A file that is not TOML shows an error with the line', ({ terminal }) =>
  shows(terminal, repoWith('# settings\nthis is not toml\n'), /🔴\s+error: \.twilightfactory\.toml: not valid TOML at line 2/));

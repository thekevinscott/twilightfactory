/**
 * Reading `.twilightfactory.toml`, found at the repo root even when tf starts in a subdirectory, and how its problems show in the
 * status row.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TerminalFactory } from 'curtaincall/vitest';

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

const shows = async (terminal: TerminalFactory, cwd: string, status: RegExp) =>
  waitForStatus((await startTf(terminal, { fixture: 'state/tests-due', cwd, cols: 160, env: { GH_TOKEN: 'gho_footer' } })).term, status);

/** The config file is optional. With none, tf behaves as it did before config existed. */
test('Without a config file tf shows its state as before', ({ terminal }) => shows(terminal, repoWith(), /🔵\s+tests due/));

/** An empty file is valid and means all defaults. */
test('An empty config file changes nothing', ({ terminal }) => shows(terminal, repoWith(''), /🔵\s+tests due/));

/** A typo in a key shouldn't stop tf. It warns in the status row with the key's name and keeps running. */
test('An unknown key shows a warning naming the key and tf carries on', ({ terminal }) =>
  shows(terminal, repoWith('colour = "blue"\n'), /🔵\s+tests due · ⚠ \.twilightfactory\.toml: unknown key colour/));

/** A file that doesn't parse is an error, with the line number so it's quick to fix. */
test('A file that is not TOML shows an error with the line', ({ terminal }) =>
  shows(terminal, repoWith('# settings\nthis is not toml\n'), /🔴\s+error: \.twilightfactory\.toml: not valid TOML at line 2/));

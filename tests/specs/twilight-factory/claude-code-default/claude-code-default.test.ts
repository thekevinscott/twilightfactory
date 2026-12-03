import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

// `tf` opens Claude Code with tf's mod, and the mod starts tf's loop (#545). This `claude` records how it was started.
const stubClaude = (exitCode = 0) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-claude-stub-'));
  const record = path.join(dir, 'started');
  writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\npwd > "${record}"\nprintf '%s\\n' "$@" >> "${record}"\nexit ${exitCode}\n`);
  chmodSync(path.join(dir, 'claude'), 0o755);
  return { dir, started: () => readFileSync(record, 'utf8').trimEnd().split('\n') };
};

const tf = (bin: string, cwd: string, ...args: string[]) =>
  spawnSync(cli[0], [...cli.slice(1), ...args], { cwd, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 15_000 });

test('tf opens Claude Code with its mod in the current directory', () => {
  const claude = stubClaude();
  const cwd = gitRepo();
  expect(tf(claude.dir, cwd).status).toEqual(0);
  expect(claude.started()).toEqual([cwd, '--plugin-dir', path.join(cli[1], '../../mod')]);
});

test('tf exits with the code Claude Code exits with', () => {
  const claude = stubClaude(3);
  expect(tf(claude.dir, gitRepo()).status).toEqual(3);
});

test('tf says how to start Claude Code when it is not installed', () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'tf-no-claude-'));
  const result = spawnSync(process.execPath, [cli[1]], { cwd: gitRepo(), env: { ...process.env, PATH: empty }, encoding: 'utf8', timeout: 15_000 });
  expect(result.status).toEqual(1);
  expect(result.stderr).toContain('claude');
});

test('tf --help lists pi, which opens the Pi screen', () => {
  const { stdout } = spawnSync(cli[0], [...cli.slice(1), '--help'], { encoding: 'utf8', timeout: 15_000 });
  expect(stdout).toMatch(/^\s+pi\s/m);
});

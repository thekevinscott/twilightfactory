/**
 * `tf` with no command opens Claude Code with tf's mod, and the mod starts tf's loop (#545). A stub `claude` on PATH records each
 * start, so the specs see the exact commands tf runs.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

// `failPlugin` makes its `plugin` commands fail, as a Claude Code without them would.
const stubClaude = (exitCode = 0, { failPlugin = false } = {}) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-claude-stub-'));
  const record = path.join(dir, 'started');
  const plugin = failPlugin ? 'if [ "$1" = plugin ]; then exit 1; fi\n' : '';
  writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\necho "$(pwd) $*" >> "${record}"\n${plugin}exit ${exitCode}\n`);
  chmodSync(path.join(dir, 'claude'), 0o755);
  return {
    dir,
    started: () =>
      readFileSync(record, 'utf8')
        .trimEnd()
        .split('\n')
        .map(line => line.trimEnd()),
  };
};

const pkg = path.join(cli[1], '../..');

const tf = (bin: string, cwd: string, ...args: string[]) =>
  spawnSync(cli[0], [...cli.slice(1), ...args], { cwd, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 15_000 });

// A session resumed outside tf (the daemon, `claude --continue`) has no `--plugin-dir`, so the mod is installed for this repo instead (#872).
/**
 * A session resumed outside tf (the daemon, `claude --continue`) has no `--plugin-dir`, so tf installs the mod for this repo from
 * its own folder first (#872).
 */
test.skip('tf installs its mod for this repo, read from its own folder, then opens Claude Code in the current directory', () => {
  const claude = stubClaude();
  const cwd = gitRepo();
  expect(tf(claude.dir, cwd).status).toEqual(0);
  expect(claude.started()).toEqual([`${cwd} plugin marketplace add ${pkg} --scope local`, `${cwd} plugin install tf@twilight-factory --scope local`, cwd]);
});

/**
 * When the `plugin` commands fail, as on a Claude Code without them, tf still opens with the mod as a plugin folder and warns on
 * stderr.
 */
test.skip('tf opens Claude Code with its mod as a plugin folder when it cannot install the mod', () => {
  const claude = stubClaude(0, { failPlugin: true });
  const cwd = gitRepo();
  const result = tf(claude.dir, cwd);
  expect(result.status).toEqual(0);
  expect(claude.started().at(-1)).toEqual(`${cwd} --plugin-dir ${path.join(pkg, 'mod')}`);
  expect(result.stderr).toContain('tf:');
});

/** tf passes Claude Code's exit code through, so scripts and shells see how the session ended. */
test.skip('tf exits with the code Claude Code exits with', () => {
  const claude = stubClaude(3);
  expect(tf(claude.dir, gitRepo()).status).toEqual(3);
});

/** With no `claude` on PATH, tf fails with a message that names it rather than a raw spawn error. */
test.skip('tf says how to start Claude Code when it is not installed', () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'tf-no-claude-'));
  const result = spawnSync(process.execPath, [cli[1]], { cwd: gitRepo(), env: { ...process.env, PATH: empty }, encoding: 'utf8', timeout: 15_000 });
  expect(result.status).toEqual(1);
  expect(result.stderr).toContain('claude');
});

/** The old Pi screen stays one command away, and help lists it. */
test.skip('tf --help lists pi, which opens the Pi screen', () => {
  const { stdout } = spawnSync(cli[0], [...cli.slice(1), '--help'], { encoding: 'utf8', timeout: 15_000 });
  expect(stdout).toMatch(/^\s+pi\s/m);
});

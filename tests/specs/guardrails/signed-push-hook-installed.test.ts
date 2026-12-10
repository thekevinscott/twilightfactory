/**
 * `install-pre-push.sh` installs a pre-push hook that runs main's signed-commit check no matter what a branch's lefthook.yml says. Each spec runs it in a throwaway clone with a bare remote (#1288).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

const run = (cwd: string, cmd: string, ...args: string[]) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });

const git = (cwd: string, ...args: string[]) => run(cwd, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args);

/** A branch that drops the pre-push entry from lefthook.yml still gets main's signed-commit check on push (#1288). */
test('After install, a push from a branch without the pre-push entry in lefthook.yml still rejects an unsigned commit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'install-pre-push-'));
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  git(dir, 'init', '--bare', '-b', 'main', remote);
  git(dir, 'clone', remote, work);
  mkdirSync(join(work, '.lefthook'));
  copyFileSync(join(root, '.lefthook/signed-commits.sh'), join(work, '.lefthook/signed-commits.sh'));
  writeFileSync(
    join(work, 'lefthook.yml'),
    'pre-push:\n  commands:\n    signed-commits:\n      use_stdin: true\n      run: bash .lefthook/signed-commits.sh\n',
  );
  git(work, 'add', '.');
  git(work, 'commit', '-m', 'main');
  git(work, 'push', '--no-verify', 'origin', 'main');

  run(work, 'bash', join(root, '.lefthook/install-pre-push.sh'));

  git(work, 'checkout', '-q', '-b', 'issue');
  writeFileSync(join(work, 'lefthook.yml'), 'pre-commit:\n  commands: {}\n');
  git(work, 'commit', '-am', 'drop the pre-push entry');
  const head = git(work, 'rev-parse', 'HEAD').stdout.trim();

  const push = git(work, 'push', 'origin', 'issue');
  expect(push.status).not.toBe(0);
  expect(push.stderr).toContain(head);
});

/** Any lefthook run syncs hooks when lefthook.yml changes. That sync must not replace the installed hook with a branch's looser one (#1306). */
test('After install, a lefthook hook sync from a branch does not replace the signed-commit check on push', () => {
  const dir = mkdtempSync(join(tmpdir(), 'install-pre-push-'));
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  const lefthook = join(root, 'node_modules/.bin/lefthook');
  const withLefthook = { ...env, LEFTHOOK_BIN: lefthook };
  git(dir, 'init', '--bare', '-b', 'main', remote);
  git(dir, 'clone', remote, work);
  mkdirSync(join(work, '.lefthook'));
  copyFileSync(join(root, '.lefthook/signed-commits.sh'), join(work, '.lefthook/signed-commits.sh'));
  writeFileSync(
    join(work, 'lefthook.yml'),
    'pre-commit:\n  commands:\n    ok:\n      run: "true"\npre-push:\n  commands:\n    signed-commits:\n      use_stdin: true\n      run: bash .lefthook/signed-commits.sh\n',
  );
  git(work, 'add', '.');
  git(work, 'commit', '--no-verify', '-m', 'main');
  git(work, 'push', '--no-verify', 'origin', 'main');

  run(work, lefthook, 'install', '--force');
  run(work, 'bash', join(root, '.lefthook/install-pre-push.sh'));

  git(work, 'checkout', '-q', '-b', 'issue');
  writeFileSync(join(work, 'lefthook.yml'), 'pre-commit:\n  commands:\n    ok:\n      run: "true"\npre-push:\n  commands:\n    ok:\n      run: "true"\n');
  // lefthook skips its sync while lefthook.yml is no newer than its last install, to the second.
  const later = new Date(Date.now() + 5000);
  utimesSync(join(work, 'lefthook.yml'), later, later);
  const commit = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-am', 'loosen pre-push'], {
    cwd: work,
    env: withLefthook,
    encoding: 'utf8',
  });
  expect(commit.status).toBe(0);
  const head = git(work, 'rev-parse', 'HEAD').stdout.trim();

  const push = spawnSync('git', ['push', 'origin', 'issue'], { cwd: work, env: withLefthook, encoding: 'utf8' });
  expect(push.status).not.toBe(0);
  expect(push.stderr).toContain(head);
});

/** A `lefthook install` run while hooks-tf is core.hooksPath writes a regular pre-commit file there. The next install must replace it with the link to lefthook's hook, not fail on it (#2309). */
test('Install replaces a regular pre-commit file in hooks-tf with a link to lefthook pre-commit hook', () => {
  const dir = mkdtempSync(join(tmpdir(), 'install-pre-push-'));
  const work = join(dir, 'work');
  git(dir, 'init', '-b', 'main', work);
  const hooks = join(work, '.git/hooks');
  const hooksTf = join(work, '.git/hooks-tf');
  writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 0\n');
  mkdirSync(hooksTf);
  writeFileSync(join(hooksTf, 'pre-commit'), '#!/bin/sh\nexit 0\n');

  const install = run(work, 'bash', join(root, '.lefthook/install-pre-push.sh'));

  expect(install.stderr).toBe('');
  expect(install.status).toBe(0);
  expect(readlinkSync(join(hooksTf, 'pre-commit'))).toBe(join(hooks, 'pre-commit'));
});

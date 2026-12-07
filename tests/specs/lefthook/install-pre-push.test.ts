import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

const run = (cwd: string, cmd: string, ...args: string[]) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });

const git = (cwd: string, ...args: string[]) =>
  run(cwd, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args);

// A branch that drops the pre-push entry from lefthook.yml still gets main's signed-commit check on push (#1288).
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

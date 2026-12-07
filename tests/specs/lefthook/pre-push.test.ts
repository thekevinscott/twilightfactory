import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const zero = '0'.repeat(40);
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env,
    encoding: 'utf8',
  }).stdout.trim();

const repo = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pre-push-'));
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  git(dir, 'init', '--bare', '-b', 'main', remote);
  git(dir, 'clone', remote, work);
  git(work, 'commit', '--allow-empty', '-m', 'one');
  return { work, head: git(work, 'rev-parse', 'HEAD') };
};

const config = parse(readFileSync(join(root, 'lefthook.yml'), 'utf8'));
const command = config['pre-push']?.commands?.['signed-commits'];

const prePush = (cwd: string, stdin: string) =>
  spawnSync('bash', ['-c', (command?.run ?? 'true').replaceAll('.lefthook/', `${root}.lefthook/`)], {
    cwd,
    env,
    encoding: 'utf8',
    input: stdin,
  });

test('lefthook runs the signed-commits check on pre-push, with the pushed refs on stdin', () => {
  expect(command?.use_stdin).toBe(true);
});

// The ruleset on this repo rejects unsigned commits, so a push carrying one blocks its pull request (#1270).
test('The pre-push hook rejects a push that carries an unsigned commit', () => {
  const { work, head } = repo();
  const result = prePush(work, `refs/heads/main ${head} refs/heads/main ${zero}\n`);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(head);
});

test('The pre-push hook passes a push whose commits are all on the remote already', () => {
  const { work, head } = repo();
  git(work, 'push', '--no-verify', 'origin', 'main');
  const result = prePush(work, `refs/heads/issue ${head} refs/heads/issue ${zero}\n`);
  expect(result.status).toBe(0);
});

test('The pre-push hook passes a branch delete', () => {
  const { work, head } = repo();
  const result = prePush(work, `(delete) ${zero} refs/heads/main ${head}\n`);
  expect(result.status).toBe(0);
});

// A branch that edits the check can't loosen it for its own push: the hook runs main's copy (#1270).
test("The pre-push hook runs origin/main's copy of the check, with the pushed refs on stdin", () => {
  const { work } = repo();
  git(work, 'checkout', '-q', '-b', 'scratch');
  mkdirSync(join(work, '.lefthook'));
  writeFileSync(join(work, '.lefthook/signed-commits.sh'), 'cat >&2\necho from-main >&2\nexit 3\n');
  git(work, 'add', '.lefthook');
  git(work, 'commit', '-m', 'main check');
  git(work, 'push', '--no-verify', 'origin', 'HEAD:main');
  git(work, 'fetch', 'origin');
  const line = `refs/heads/issue ${zero} refs/heads/issue ${zero}\n`;
  const result = prePush(work, line);
  expect(result.status).toBe(3);
  expect(result.stderr).toContain('from-main');
  expect(result.stderr).toContain(line.trim());
});

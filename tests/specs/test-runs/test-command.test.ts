/** `tf test`, which runs named specs on GitHub Actions instead of on this box (#1650). */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const write = (file: string, body: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(body));
};

const log = [
  '##[group]Run tests/docker/run.sh replay tests/specs/fails.test.ts',
  ' ✓ tests/specs/passes.test.ts (1 test) 200ms',
  ' FAIL  tests/specs/fails.test.ts > it fails on purpose',
  'AssertionError: expected 1 to be 2',
  ' ❯ tests/specs/fails.test.ts:4:13',
  '',
  '##[error]Process completed with exit code 1.',
]
  .map(line => `2026-12-08T12:01:00.0000000Z ${line}`)
  .join('\n');

/**
 * The loop pushes HEAD to a throwaway `tf-test/` ref, dispatches pr-tests.yml with the named specs, hears the run end through its gh
 * watch, and deletes the ref. The agent sees each failure and its message, and a non-zero exit (#1650).
 */
test('tf test prints each failing test and its message from the run it dispatched, then deletes its ref', async () => {
  const cwd = gitRepo();
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-origin-'));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['config', 'remote.origin.pushurl', bare], { cwd });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();

  const fixture = mkdtempSync(path.join(tmpdir(), 'tf-test-command-'));
  const repo = path.join(fixture, 'api.github.com', 'repos', 'thekevinscott', 'twilightfactory');
  const now = new Date().toISOString();
  write(path.join(repo, 'actions', 'workflows', 'pr-tests.yml', 'dispatches.json'), { workflow_run_id: 4242 });
  write(path.join(repo, 'actions', 'workflows', 'pr-tests.yml', 'runs.json'), {
    total_count: 1,
    workflow_runs: [
      {
        id: 4242,
        status: 'completed',
        conclusion: 'failure',
        head_branch: 'tf-test/anything',
        head_sha: sha,
        path: '.github/workflows/pr-tests.yml',
        created_at: now,
        updated_at: now,
        run_started_at: now,
        display_title: 'PR tests (tf-test/anything)',
        html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/4242',
      },
    ],
  });
  write(path.join(repo, 'actions', 'runs', '4242', 'jobs.json'), {
    total_count: 1,
    jobs: [{ id: 424, name: 'named specs', status: 'completed', conclusion: 'failure', steps: [{ name: 'Tests', conclusion: 'failure' }] }],
  });
  write(path.join(repo, 'actions', 'jobs', '424', 'logs.json'), log);

  const { log: commands } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture, commands), GH_TOKEN: 'gho_tf_test' });
  const result = await promisify(execFile)(cli[0], [...cli.slice(1), 'test', 'tests/specs/fails.test.ts'], { cwd, env, encoding: 'utf8' }).then(
    ({ stdout }) => ({ code: 0, stdout }),
    (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }),
  );

  expect(result.stdout).toContain('tests/specs/fails.test.ts > it fails on purpose');
  expect(result.stdout).toContain('AssertionError: expected 1 to be 2');
  expect(result.code).toBe(1);
  const dispatch = requestLog(loopLog(commands)).find(({ method, url }) => method === 'POST' && url.endsWith('/actions/workflows/pr-tests.yml/dispatches'));
  const body = JSON.parse(String(dispatch?.body));
  expect(body.ref).toMatch(/^tf-test\//);
  expect(JSON.parse(body.inputs.args)).toEqual(['tests/specs/fails.test.ts']);
  expect(execFileSync('git', ['for-each-ref', 'refs/heads/tf-test/'], { cwd: bare, encoding: 'utf8' })).toBe('');
}, 60_000);

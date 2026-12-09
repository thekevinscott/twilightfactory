/** `tf test` against a loop that predates its `POST /test` call (#1873). */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';
import { socketPath } from '../../../packages/twilight-factory/src/active-session.ts';

const write = (file: string, body: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(body));
};

const log = [' FAIL  tests/specs/fails.test.ts > it fails on purpose', 'AssertionError: expected 1 to be 2', '##[error]Process completed with exit code 1.']
  .map(line => `2026-12-08T12:01:00.0000000Z ${line}`)
  .join('\n');

/**
 * A loop started before #1650 answers "no such call: POST /test". `tf test` then dispatches the run, prints the failures and deletes
 * its ref itself, so an agent isn't stuck until the loop restarts (#1873).
 */
test('tf test runs the specs on Actions itself when the running loop does not serve POST /test', async () => {
  const cwd = gitRepo();
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-origin-'));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['config', 'remote.origin.pushurl', bare], { cwd });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();

  const fixture = mkdtempSync(path.join(tmpdir(), 'tf-test-old-loop-'));
  const repo = path.join(fixture, 'api.github.com', 'repos', 'thekevinscott', 'twilightfactory');
  const now = new Date().toISOString();
  write(path.join(repo, 'actions', 'workflows', 'pr-tests.yml', 'dispatches.json'), { workflow_run_id: 4343 });
  write(path.join(repo, 'actions', 'workflows', 'pr-tests.yml', 'runs.json'), {
    total_count: 1,
    workflow_runs: [
      {
        id: 4343,
        status: 'completed',
        conclusion: 'failure',
        head_branch: 'tf-test/anything',
        head_sha: sha,
        path: '.github/workflows/pr-tests.yml',
        created_at: now,
        updated_at: now,
        run_started_at: now,
        display_title: 'PR tests (tf-test/anything)',
        html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/4343',
      },
    ],
  });
  write(path.join(repo, 'actions', 'runs', '4343', 'jobs.json'), {
    total_count: 1,
    jobs: [{ id: 434, name: 'named specs', status: 'completed', conclusion: 'failure', steps: [{ name: 'Tests', conclusion: 'failure' }] }],
  });
  write(path.join(repo, 'actions', 'jobs', '434', 'logs.json'), log);

  const runtime = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const previous = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = runtime;
  const socket = socketPath('thekevinscott/twilightfactory');
  process.env.XDG_RUNTIME_DIR = previous;
  mkdirSync(path.dirname(socket), { recursive: true });
  const oldLoop = createServer((req, res) => {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `no such call: ${req.method} ${new URL(req.url ?? '/', 'http://tf').pathname}` }));
  });
  onTestFinished(() => void oldLoop.close());
  await new Promise<void>(resolve => {
    oldLoop.listen(socket, resolve);
  });

  const { log: commands } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture, commands), GH_TOKEN: 'gho_tf_test', XDG_RUNTIME_DIR: runtime, TF_WATCH_MS: '1000' };
  const result = await promisify(execFile)(cli[0], [...cli.slice(1), 'test', 'tests/specs/fails.test.ts'], { cwd, env, encoding: 'utf8' }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
  );

  expect(result.stderr).not.toContain('no such call');
  expect(result.stdout).toContain('tests/specs/fails.test.ts > it fails on purpose');
  expect(result.stdout).toContain('AssertionError: expected 1 to be 2');
  expect(result.code).toBe(1);
  const dispatch = requestLog(commands).find(({ method, url }) => method === 'POST' && url.endsWith('/actions/workflows/pr-tests.yml/dispatches'));
  expect(JSON.parse(JSON.parse(String(dispatch?.body)).inputs.args)).toEqual(['tests/specs/fails.test.ts']);
  expect(execFileSync('git', ['for-each-ref', 'refs/heads/tf-test/'], { cwd: bare, encoding: 'utf8' })).toBe('');
}, 60_000);

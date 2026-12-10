/** `tf issue` and `tf prompt` asked for something that doesn't exist (#2241). */
import { type ChildProcess, execFile, spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, test } from 'vitest';
import { stubBin } from '../../../claude-code.ts';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const answered = async (ready: () => boolean, tries = 150): Promise<void> => {
  if (tries === 0 || ready()) {
    return;
  }
  await sleep(100);
  return answered(ready, tries - 1);
};

const slow = { TF_WATCH_MS: '600000', TF_REFRESH_MS: '600000', TF_POLL_MS: '600000' };

// pr-pane/recent, where GitHub answers 404 for issue #999999.
const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-missing-target-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/pr-pane/recent', import.meta.url)), dir, { recursive: true });
  const issues = path.join(dir, 'api.github.com/repos/thekevinscott/twilightfactory/issues');
  mkdirSync(path.join(issues, '999999'), { recursive: true });
  const notFound = JSON.stringify({ message: 'Not Found' });
  writeFileSync(path.join(issues, '999999.404.json'), notFound);
  writeFileSync(path.join(issues, '999999/comments?per_page=100.404.json'), notFound);
  return dir;
};

const withLoop = async () => {
  const dir = fixture();
  const { log: loopLog } = await proxyRequests();
  const { log: commandLog } = await proxyRequests();
  const cwd = gitRepo();
  const shared = {
    ...process.env,
    ...slow,
    GH_TOKEN: 'gho_missing_target',
    PATH: `${stubBin()}:${process.env.PATH}`,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  started.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: { ...shared, ...proxyEnv(dir, loopLog) }, stdio: 'ignore' }));
  const env = { ...shared, ...proxyEnv(dir, commandLog) };
  await answered(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env }).status === 0);
  // Async, since the test proxy answers the loop from this process: a sync run would block it until the command times out.
  return (...args: string[]) =>
    new Promise<{ stderr: string; status: number }>(resolve => {
      execFile(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8', timeout: 40_000 }, (error, _stdout, stderr) =>
        resolve({ stderr, status: error === null ? 0 : Number(error.code) }),
      );
    });
};

/** Each of these used to print a Node stack trace that blamed tf's loop for not reading GitHub, when the input named nothing that exists (#2241). Now each prints one line that names what is missing and exits 1. */
describe('a target that does not exist', () => {
  /** An issue number GitHub answers 404 for, a number that isn't one, and a scheduled agent with no folder in `agents/`. */
  test.each([
    { args: ['issue', '999999', '--json'], target: '999999' },
    { args: ['issue', 'abc', '--json'], target: 'abc' },
    { args: ['prompt', 'agent', 'nope'], target: 'nope' },
  ])(
    'tf $args.0 $args.1 says plainly that $target does not exist',
    async ({ args, target }) => {
      const tf = await withLoop();
      const { stderr, status } = await tf(...args);
      expect(stderr).not.toContain("tf's loop could not read GitHub");
      expect(stderr).not.toMatch(/^\s+at /m);
      expect(stderr.trimEnd().split('\n')).toEqual([expect.stringContaining(target)]);
      expect(status).toBe(1);
    },
    90_000,
  );
});

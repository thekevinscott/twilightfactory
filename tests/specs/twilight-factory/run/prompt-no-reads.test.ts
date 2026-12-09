/** `tf prompt` builds an agent's prompt from the running loop, not from GitHub (#1403). */
import { type ChildProcess, execFile, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterEach, expect, test } from 'vitest';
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

/** The mod runs `tf prompt` on every agent start. The loop builds the prompt from what its client holds, so the command's own request log stays empty while the prompt still carries the issue's title and body (#1403). */
test('tf prompt sends nothing to GitHub of its own', async () => {
  const { log: loopLog } = await proxyRequests();
  const { log: commandLog } = await proxyRequests();
  const cwd = gitRepo();
  const shared = {
    ...process.env,
    ...slow,
    GH_TOKEN: 'gho_prompt_no_reads',
    PATH: `${stubBin()}:${process.env.PATH}`,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  started.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: { ...shared, ...proxyEnv('tf-mod/agent-request', loopLog) }, stdio: 'ignore' }));
  const env = { ...shared, ...proxyEnv('tf-mod/agent-request', commandLog) };
  await answered(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env }).status === 0);
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'prompt', 'issue', '91'], { cwd, env, encoding: 'utf8' });
  expect(requestLog(commandLog).map(({ method, url }) => `${method} ${url}`)).toEqual([]);
  expect(stdout).toContain('Work on issue #91: Fix the thing');
  expect(stdout).toContain('The widget breaks on empty input.');
}, 60_000);

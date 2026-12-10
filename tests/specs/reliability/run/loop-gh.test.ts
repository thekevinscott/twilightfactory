/**
 * `tf state` and `tf status` ask the running loop instead of reading GitHub themselves. The loop holds tf's one GitHub client (#1158). The commands get a proxy session of their own, so their requests log apart from the loop's.
 */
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

// tf's loop on `fixture`. The commands get a proxy session of their own, so their requests log apart from the loop's.
const loop = async (fixture: string) => {
  const { log: loopLog } = await proxyRequests();
  const { log: commandLog } = await proxyRequests();
  const cwd = gitRepo();
  const shared = {
    ...process.env,
    GH_TOKEN: 'gho_loop_gh',
    PATH: `${stubBin()}:${process.env.PATH}`,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  started.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: { ...shared, ...proxyEnv(fixture, loopLog) }, stdio: 'ignore' }));
  const env = { ...shared, ...proxyEnv(fixture, commandLog) };
  await answered(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env }).status === 0);
  // Not spawnSync: the proxy answers from this process, so a blocked event loop would stall the loop's reads.
  const tf = (...args: string[]) =>
    promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' }).then(
      ({ stdout }) => stdout,
      () => undefined,
    );
  return { tf, commandLog };
};

/** The command's own request log stays empty, so a screen refresh costs no GitHub calls (#1158). */
test("tf state answers from the loop's gh without reading GitHub itself", async () => {
  const { tf, commandLog } = await loop('pr-pane/recent');
  const state = async () => JSON.parse((await tf('state', '--json')) ?? 'null');
  await expect.poll(async () => (await state())?.issues?.map((issue: { number: number }) => issue.number), { timeout: 15_000 }).toEqual([91, 90]);
  expect((await state()).main).toEqual({ state: 'STOP', running: 'plain', label: 'tests running (plain)', tone: 'green' });
  expect(requestLog(commandLog)).toEqual([]);
}, 30_000);

/** Same as `tf state`: the status text comes from the loop, and the command makes no GitHub calls of its own. */
test("tf status answers from the loop's gh without reading GitHub itself", async () => {
  const { tf, commandLog } = await loop('chat-context/repo');
  await expect
    .poll(() => tf('status'), { timeout: 15_000 })
    .toContain('Open issues:\n  #55 "Fixture issue" [red] https://github.com/thekevinscott/twilightfactory/issues/55');
  expect(requestLog(commandLog)).toEqual([]);
}, 30_000);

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
  for (const child of started.splice(0)) { child.kill('SIGKILL'); }
});

const answered = async (ready: () => boolean, tries = 150): Promise<void> => {
  if (tries === 0 || ready()) { return; }
  await sleep(100);
  return answered(ready, tries - 1);
};

// Waits until the loop has sent nothing for `quiet` ms, then returns how many requests it sent.
const settled = async (log: string, quiet = 2000): Promise<number> => {
  const before = requestLog(log).length;
  await sleep(quiet);
  const after = requestLog(log).length;
  return after === before ? after : settled(log, quiet);
};

// #1391: the mod asks the loop for the state every 90s per session and on every notice. A read answers from what the
// loop's gh already holds, so it sends nothing to GitHub. The loop's own timers are pushed out of the way.
test("tf state sends nothing to GitHub from the loop when a screen asks", async () => {
  const { log: loopLog } = await proxyRequests();
  const { log: commandLog } = await proxyRequests();
  const cwd = gitRepo();
  const slow = { TF_WATCH_MS: '600000', TF_REFRESH_MS: '600000', TF_POLL_MS: '600000' };
  const shared = {
    ...process.env,
    ...slow,
    GH_TOKEN: 'gho_state_no_reads',
    PATH: `${stubBin()}:${process.env.PATH}`,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  started.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: { ...shared, ...proxyEnv('pr-pane/recent', loopLog) }, stdio: 'ignore' }));
  const env = { ...shared, ...proxyEnv('pr-pane/recent', commandLog) };
  await answered(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env }).status === 0);
  const tf = (...args: string[]) => promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' }).then(({ stdout }) => stdout, () => undefined);
  const state = async () => JSON.parse((await tf('state', '--json')) ?? 'null');
  await expect.poll(async () => (await state())?.issues?.map((issue: { number: number }) => issue.number), { timeout: 15_000 }).toEqual([91, 90]);
  const before = await settled(loopLog);
  expect((await state())?.issues?.map((issue: { number: number }) => issue.number)).toEqual([91, 90]);
  expect((await state())?.issues?.map((issue: { number: number }) => issue.number)).toEqual([91, 90]);
  await settled(loopLog);
  expect(requestLog(loopLog).slice(before).map(({ method, url }) => `${method} ${url}`)).toEqual([]);
}, 60_000);

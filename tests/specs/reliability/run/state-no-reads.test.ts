/**
 * Screen reads of tf's state cost no GitHub calls (#1391). The mod asks the loop for the state every 90s per session and on every notice, so each read answers from what the loop's client already holds.
 */
import { type ChildProcess, execFile, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterEach, expect, test, vi } from 'vitest';
import { stubBin } from '../../../claude-code.ts';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const answered = (ready: () => boolean) =>
  vi.waitFor(
    () => {
      if (!ready()) {
        throw new Error("tf's loop does not answer yet");
      }
    },
    { timeout: 15_000, interval: 100 },
  );

// Waits until `count` has not grown for `quiet` ms, then returns it.
const steady = async (count: () => number, quiet = 2000): Promise<number> => {
  const before = count();
  await sleep(quiet);
  const after = count();
  return after === before ? after : steady(count, quiet);
};

// Waits until the loop has sent nothing for `quiet` ms, then returns how many requests it sent.
const settled = (log: string) => steady(() => requestLog(log).length);

// Starts the loop on its own proxy log and returns a `tf` that runs on another.
const loopWithScreen = async (timers: Record<string, string>) => {
  const { log: loopLog } = await proxyRequests();
  const { log: commandLog } = await proxyRequests();
  const cwd = gitRepo();
  const shared = {
    ...process.env,
    ...timers,
    GH_TOKEN: 'gho_state_no_reads',
    PATH: `${stubBin()}:${process.env.PATH}`,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  const loop = spawn(cli[0], [...cli.slice(1), 'run', '--ticks'], {
    cwd,
    env: { ...shared, ...proxyEnv('pr-pane/recent', loopLog) },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  started.push(loop);
  let output = '';
  loop.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const mainTicks = () => output.match(/^tick: main \d+$/gm)?.length ?? 0;
  const env = { ...shared, ...proxyEnv('pr-pane/recent', commandLog) };
  await answered(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env }).status === 0);
  const tf = (...args: string[]) =>
    promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' }).then(
      ({ stdout }) => stdout,
      () => undefined,
    );
  const state = async () => JSON.parse((await tf('state', '--json')) ?? 'null');
  const listed = async () => (await state())?.issues?.map((issue: { number: number }) => issue.number);
  return { loopLog, commandLog, tf, listed, mainTicks };
};

const slow = { TF_WATCH_MS: '600000', TF_REFRESH_MS: '600000', TF_POLL_MS: '600000' };

/** The loop's own timers are pushed out of the way. Two more state reads after it settles add no requests to the loop's log (#1391). */
test('tf state sends nothing to GitHub from the loop when a screen asks', async () => {
  const { loopLog, listed } = await loopWithScreen(slow);
  await expect.poll(listed, { timeout: 15_000 }).toEqual([91, 90]);
  const before = await settled(loopLog);
  expect(await listed()).toEqual([91, 90]);
  expect(await listed()).toEqual([91, 90]);
  await settled(loopLog);
  expect(
    requestLog(loopLog)
      .slice(before)
      .map(({ method, url }) => `${method} ${url}`),
  ).toEqual([]);
}, 60_000);

/** The loop reads what a screen shows when a GitHub event fires, not on its refresh timer (#1391). The repository's newest comments are read only for the state, so they count its reads, from after the first polls' events settle (#1667). */
test('the loop does not reread the state on its refresh timer', async () => {
  const { loopLog, listed, mainTicks } = await loopWithScreen({ ...slow, TF_REFRESH_MS: '100' });
  await expect.poll(listed, { timeout: 15_000 }).toEqual([91, 90]);
  const notes = () => requestLog(loopLog).filter(({ url }) => url.includes('/issues/comments?')).length;
  const before = await steady(notes);
  // Main reruns on the refresh timer, so eight of its ticks span eight refreshes.
  const ticked = mainTicks();
  await expect.poll(mainTicks, { timeout: 15_000 }).toBeGreaterThanOrEqual(ticked + 8);
  expect(notes()).toBe(before);
}, 60_000);

/** `tf issue`, which the mod runs for each issue that leaves its list, answers from what the loop holds too (#1391). */
test('tf issue sends nothing to GitHub of its own', async () => {
  const { commandLog, tf, listed } = await loopWithScreen(slow);
  await expect.poll(listed, { timeout: 15_000 }).toEqual([91, 90]);
  const answer = await tf('issue', '90', '--json');
  expect(requestLog(commandLog).map(({ method, url }) => `${method} ${url}`)).toEqual([]);
  expect(JSON.parse(answer ?? 'null')).toMatchObject({ number: 90, title: 'Open since last week', state: 'open' });
}, 60_000);

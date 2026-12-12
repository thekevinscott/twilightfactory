/**
 * The budget for the tf commands specs and the mod call most, and for tf's loop from start to ready (#3659). Specs go
 * through tf's public commands on purpose, so a slow spec is a slow tf. Kevin wants them "blazing fast", and this keeps
 * their start-up from creeping back up. Each command answers within 0.1 s, as Kevin asks of most of tf (#3679).
 */
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

// Loop starts set on 2026-12-11 from a CI run of 531 to 557 ms; ratchet it down from the numbers CI logs. Commands
// took 79 to 114 ms there, and Kevin wants each under 0.1 s (#3679).
const COMMAND_MS = 100;
const LOOP_READY_MS = 750;

const RUNS = 5;

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

const tf = async (cwd: string, env: NodeJS.ProcessEnv, args: string[]) => {
  const started = performance.now();
  await promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' });
  return Math.round(performance.now() - started);
};

// The loop in a runtime folder of its own, so the commands find its socket and no other loop's.
const startLoop = (cwd: string) => {
  const env = { ...process.env, ...proxyEnv('state/waiting'), GH_TOKEN: 'gho_budget', XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')) };
  const started = performance.now();
  const loop = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: 'ignore' });
  onTestFinished(() => {
    loop.kill('SIGKILL');
  });
  return { env, started };
};

// Asks until the command answers: the time from the loop's spawn to the end of the first answer.
const firstAnswer = async (cwd: string, env: NodeJS.ProcessEnv, started: number, args: string[]) => {
  let answered = false;
  while (!answered) {
    // A failed command means no loop answers yet.
    answered = await tf(cwd, env, args).then(
      () => true,
      () => false,
    );
  }
  return Math.round(performance.now() - started);
};

const COMMANDS = [['--help'], ['settings', '--json'], ['agents', '--json'], ['issue', 'list', '--json'], ['pane', '--json'], ['active', '--json']];

/** The median of five runs of each command after a warm-up, against a loop that runs. Soft asserts report every command that misses. */
test(`each common tf command answers within ${COMMAND_MS}ms`, { timeout: 60_000 }, async () => {
  const cwd = gitRepo();
  const { env, started } = startLoop(cwd);
  await firstAnswer(cwd, env, started, ['pane', '--json']);
  const medians: Record<string, number> = {};
  for (const args of COMMANDS) {
    await tf(cwd, env, args);
    const runs: number[] = [];
    while (runs.length < RUNS) {
      runs.push(await tf(cwd, env, args));
    }
    medians[args.join(' ')] = median(runs);
  }
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limits can be ratcheted from them.
  console.log(`tf commands in ms (budget ${COMMAND_MS}): ${JSON.stringify(medians)}`);
  for (const [command, elapsed] of Object.entries(medians)) {
    expect.soft(elapsed, `median ms for tf ${command}, of ${JSON.stringify(medians)}`).toBeLessThanOrEqual(COMMAND_MS);
  }
});

/** The median of five loop starts after a warm-up: the time from spawning `tf run` until `tf settings --json` answers from it. */
test(`tf's loop answers a command within ${LOOP_READY_MS}ms of starting`, { timeout: 60_000 }, async () => {
  const start = async () => {
    const cwd = gitRepo();
    const { env, started } = startLoop(cwd);
    return firstAnswer(cwd, env, started, ['settings', '--json']);
  };
  const warmUp = await start();
  const starts: number[] = [];
  while (starts.length < RUNS) {
    starts.push(await start());
  }
  const ready = median(starts);
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`tf loop start to ready in ms: median ${ready} (budget ${LOOP_READY_MS}); warm-up ${warmUp}, starts ${JSON.stringify(starts)}`);
  expect(ready, `median ms from spawning tf's loop to its first answer, of ${JSON.stringify(starts)} after ${warmUp}`).toBeLessThanOrEqual(LOOP_READY_MS);
});

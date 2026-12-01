import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const subagents = fileURLToPath(new URL('../../../../packages/twilight-factory/src/subagents.ts', import.meta.url));

// pi-subagents starts each runner detached, in its own process group; a detached sleep stands in for one.
// The fake pi answers the spawn request the way pi-subagents does: an async-started event with the pid, then the reply.
const script = (exit: string, before: string) => `
  import { spawn } from 'node:child_process';
  import { startAgent } from ${JSON.stringify(subagents)};
  const runner = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' });
  runner.unref();
  const listeners = new Map();
  const pi = { events: {
    on: (event, listener) => { listeners.set(event, listener); return () => listeners.delete(event); },
    emit: (event, request) => {
      if (event !== 'subagents:rpc:v1:request') { return; }
      listeners.get('subagent:async-started')?.({ id: 'run-1', pid: runner.pid });
      listeners.get('subagents:rpc:v1:reply:' + request.requestId)?.({ success: true, data: { details: { asyncId: 'run-1' } } });
    },
  } };
  ${before}
  await startAgent(pi, 'conflict-resolver', process.cwd(), 'task');
  console.log(runner.pid);
  ${exit}
`;

// The container has no init to reap orphans, so a killed runner can stay a zombie.
const alive = (pid: number) => {
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
};

const runners: number[] = [];
const tfs: ChildProcess[] = [];
afterEach(() => {
  for (const tf of tfs.splice(0)) { tf.kill('SIGKILL'); }
  for (const pid of runners.splice(0)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Stopped by the test.
    }
  }
});

const runnerPid = async (tf: ChildProcess) => {
  const [chunk] = await once(tf.stdout!, 'data');
  const pid = Number(String(chunk).trim());
  runners.push(pid);
  return pid;
};

const run = (exit: string, before = '') => {
  const tf = spawn('node', ['--input-type=module', '-e', script(exit, before)], { stdio: ['ignore', 'pipe', 'inherit'] });
  tfs.push(tf);
  return { tf, exited: once(tf, 'exit') };
};

test('It stops the agents it started when tf exits', async () => {
  const { tf, exited } = run('process.exit(0);');
  const pid = await runnerPid(tf);
  await exited;
  await expect.poll(() => alive(pid)).toBe(false);
});

test('It stops the agents it started when tf gets SIGINT', async () => {
  const { tf, exited } = run('setInterval(() => {}, 1000);');
  const pid = await runnerPid(tf);
  tf.kill('SIGINT');
  await exited;
  await expect.poll(() => alive(pid)).toBe(false);
});

// Pi loads signal-exit (through proper-lockfile), which re-raises SIGINT only when its own listener is the last one.
const signalExit = `
  const reraise = () => {
    if (process.listeners('SIGINT').length !== 1) { return; }
    process.off('SIGINT', reraise);
    process.kill(process.pid, 'SIGINT');
  };
  process.on('SIGINT', reraise);
`;

test('It stops the agents it started and still dies of SIGINT when signal-exit is listening', async () => {
  const { tf, exited } = run('setInterval(() => {}, 1000);', signalExit);
  const pid = await runnerPid(tf);
  tf.kill('SIGINT');
  const [, signal] = await exited;
  expect(signal).toBe('SIGINT');
  expect(alive(pid)).toBe(false);
});

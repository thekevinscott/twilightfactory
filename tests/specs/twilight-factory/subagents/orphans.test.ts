import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const subagents = fileURLToPath(new URL('../../../../packages/twilight-factory/src/subagents.ts', import.meta.url));

// A detached sleep stands in for a pi-subagents runner, as in subagents.test.ts. The fake pi answers the spawn
// request with an async-started event carrying the pid, then the reply.
const script = (agent: string, runId: string) => `
  import { spawn } from 'node:child_process';
  import { startAgent } from ${JSON.stringify(subagents)};
  const runner = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' });
  runner.unref();
  const listeners = new Map();
  const pi = { events: {
    on: (event, listener) => { listeners.set(event, listener); return () => listeners.delete(event); },
    emit: (event, request) => {
      if (event !== 'subagents:rpc:v1:request') { return; }
      listeners.get('subagent:async-started')?.({ id: '${runId}', pid: runner.pid });
      listeners.get('subagents:rpc:v1:reply:' + request.requestId)?.({ success: true, data: { details: { asyncId: '${runId}' } } });
    },
  } };
  await startAgent(pi, '${agent}', process.cwd(), 'task');
  console.log(runner.pid);
  setInterval(() => {}, 1000);
`;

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
      // Already stopped.
    }
  }
});

// Each tf is a separate process in the same repo, as across a restart.
// Run ids are unique, as pi-subagents' are; tf keeps its records in one place for every repo.
const startTfWithAgent = async (cwd: string, agent: string) => {
  const tf = spawn('node', ['--input-type=module', '-e', script(agent, randomUUID())], {
    cwd,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  tfs.push(tf);
  const [chunk] = await once(tf.stdout!, 'data');
  const pid = Number(String(chunk).trim());
  runners.push(pid);
  return { tf, pid };
};

const killed = async (tf: ChildProcess) => {
  const exited = once(tf, 'exit');
  tf.kill('SIGKILL');
  await exited;
};

const repo = () => mkdtempSync(path.join(tmpdir(), 'tf-repo-'));

test('When tf was killed, the next tf stops the runner it left behind before starting that agent again', async () => {
  const cwd = repo();
  const first = await startTfWithAgent(cwd, 'red-fixer');
  await killed(first.tf);
  expect(alive(first.pid)).toBe(true);
  const second = await startTfWithAgent(cwd, 'red-fixer');
  await expect.poll(() => alive(first.pid)).toBe(false);
  expect(alive(second.pid)).toBe(true);
});

// Every agent dies with its tf (#377), so a different agent's runner goes too.
test('A new tf stops a killed tf\'s runner when it starts a different agent', async () => {
  const cwd = repo();
  const first = await startTfWithAgent(cwd, 'red-fixer');
  await killed(first.tf);
  const second = await startTfWithAgent(cwd, 'conflict-resolver');
  await expect.poll(() => alive(first.pid)).toBe(false);
  expect(alive(second.pid)).toBe(true);
});

test('A new tf in another repo leaves a killed tf\'s runner alone', async () => {
  const cwd = repo();
  const first = await startTfWithAgent(cwd, 'red-fixer');
  await killed(first.tf);
  await startTfWithAgent(repo(), 'red-fixer');
  expect(alive(first.pid)).toBe(true);
});

// Two tfs can run in one repo at once, as the specs do; only a killed tf's runners are left behind.
test('A new tf leaves the runner of a tf that is still running alone', async () => {
  const cwd = repo();
  const first = await startTfWithAgent(cwd, 'red-fixer');
  await startTfWithAgent(cwd, 'red-fixer');
  expect(alive(first.pid)).toBe(true);
});

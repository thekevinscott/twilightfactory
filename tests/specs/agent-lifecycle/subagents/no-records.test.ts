/**
 * tf finds its agent runners in /proc and writes no record of them under $TMPDIR (#443).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const subagents = fileURLToPath(new URL('../../../../packages/twilight-factory/src/subagents.ts', import.meta.url));

// A sleep stands in for a pi-subagents runner.
const script = `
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
  await startAgent(pi, 'red-fixer', process.cwd(), 'task');
  console.log(runner.pid);
  setInterval(() => {}, 1000);
`;

const tfs: ChildProcess[] = [];
const runners: number[] = [];
afterEach(() => {
  for (const tf of tfs.splice(0)) {
    tf.kill('SIGKILL');
  }
  for (const pid of runners.splice(0)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Already stopped.
    }
  }
});

/** A child node process starts one agent with TMPDIR pointed at an empty folder, and a sleep stands in for the runner. The folder must still be empty after the start. */
test.skip('It keeps no record on disk of the agents it starts', async () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'tf-temp-'));
  const tf = spawn('node', ['--input-type=module', '-e', script], {
    cwd: mkdtempSync(path.join(tmpdir(), 'tf-repo-')),
    env: { ...process.env, TMPDIR: temp },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  tfs.push(tf);
  const [chunk] = await once(tf.stdout!, 'data');
  runners.push(Number(String(chunk).trim()));
  expect(readdirSync(temp)).toEqual([]);
});

import { type ChildProcess, spawn } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

// `tf run` is tf's loop with no screen: no terminal, no Pi.
const run = async (fixture: string) => {
  const requests = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture, requests.log), GH_TOKEN: 'gho_run', XDG_RUNTIME_DIR: runtimeDir() };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return { requests, output: () => output };
};

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

test('It dispatches the run that is due with no screen attached', async () => {
  const { requests, output } = await run('state/tests-due');
  const dispatch = await requests.next(isDispatch);
  expect(JSON.parse(dispatch.body).inputs).toEqual({ kind: 'plain' });
  await expect.poll(output, { timeout: 15_000 }).toMatch(/^main: GO$/m);
});

test('It prints the state of a run in progress', async () => {
  const { output } = await run('pr-pane/recent');
  await expect.poll(output, { timeout: 15_000 }).toMatch(/^main: STOP \(plain run in progress\)$/m);
});

test('It prints each notice after notice:, apart from the state lines', async () => {
  const { output } = await run('notices/merged');
  await expect.poll(output, { timeout: 15_000 }).toMatch(/^notice: did not pull main: /m);
});

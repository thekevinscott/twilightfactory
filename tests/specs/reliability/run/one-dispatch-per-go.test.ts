/**
 * One dispatch of tests per commit on main, though GitHub is slow to list what tf dispatched (#1887). The spec runs
 * `tf run` against a GitHub that never lists the run or tf's mark (#2370).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

/**
 * tf dispatched tests.yml on main twice for one commit, 3s apart (#1887). The loop reruns main every 200ms, and the
 * rerun after a GO, before GitHub lists the run or the `tf/tests` mark, must not dispatch again. The spec waits for the
 * GO's tick to end, which it does once GitHub lists the run or tf stops waiting for it.
 */
test.skip('One GO dispatches one run per commit, though the loop reruns main before GitHub lists the run or its mark', async () => {
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv('state/tests-due', requests.log),
    GH_TOKEN: 'gho_one_dispatch_per_go',
    TF_REFRESH_MS: String(60 * 60 * 1000),
    TF_WATCH_MS: '200',
    TF_POLL_MS: '200',
    // This GitHub never lists the run, so the GO waits out its whole wait for it: a second, five polls, not 30 (#3680).
    TF_LISTED_WAIT_MS: '1000',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run', '--ticks'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'ignore'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const mainTicks = () => output.match(/^tick: main \d+$/gm)?.length ?? 0;
  const dispatches = () => requestLog(requests.log).filter(isDispatch).length;
  await expect.poll(dispatches, { timeout: 15_000 }).toBe(1);
  const beforeGo = mainTicks();
  await expect.poll(mainTicks, { timeout: 45_000 }).toBeGreaterThan(beforeGo);
  expect(dispatches()).toBe(1);
}, 75_000);

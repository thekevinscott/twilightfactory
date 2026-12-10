/**
 * One dispatch of tests per commit on main, though GitHub is slow to list what tf dispatched (#1887). The spec runs
 * `tf run` against a GitHub that never lists the run or tf's mark (#2370).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

// The dispatch, its mark and the wait for the mark to show take about 3s; a rerun of main after them would dispatch again.
const AFTER_DISPATCH_MS = 6000;

/**
 * tf dispatched tests.yml on main twice for one commit, 3s apart (#1887). The loop reruns main every 200ms, and the
 * rerun after a GO, before GitHub lists the run or the `tf/tests` mark, must not dispatch again.
 */
test('One GO dispatches one run per commit, though the loop reruns main before GitHub lists the run or its mark', async () => {
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv('state/tests-due', requests.log),
    GH_TOKEN: 'gho_one_dispatch_per_go',
    TF_REFRESH_MS: String(60 * 60 * 1000),
    TF_WATCH_MS: '200',
    TF_POLL_MS: '200',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: 'ignore' });
  started.push(child);
  const dispatches = () => requestLog(requests.log).filter(isDispatch).length;
  await expect.poll(dispatches, { timeout: 15_000 }).toBe(1);
  await sleep(AFTER_DISPATCH_MS);
  expect(dispatches()).toBe(1);
}, 40_000);

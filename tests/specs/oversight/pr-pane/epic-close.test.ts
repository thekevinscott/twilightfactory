/**
 * tf closes an epic by itself once all its sub-issues have closed, so finished epics don't linger open (#442).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { afterEach, expect, test, vi } from 'vitest';

interface Logged {
  method: string;
  url: string;
  body: string;
}

const isClose = ({ method, url }: Logged) => method === 'PATCH' && /\/issues\/\d+$/.test(url);

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

/**
 * The pr-pane/epic-close fixture: epic #130 whose sub-issues are all closed (#131 completed, #132 not planned),
 * epic #140 with #141 still open, and plain issue #90 with no sub-issues.
 * The issue machine closes epics, and it runs in tf's loop, `tf run` (#805).
 */
test.skip('It closes an open epic once every sub-issue is closed, and leaves the others open', async () => {
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv('pr-pane/epic-close', requests.log),
    GH_TOKEN: 'gho_epic_close',
    TF_WATCH_MS: '200',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  const close = await requests.next(isClose);
  expect(close.url).toMatch(/\/issues\/130$/);
  expect(JSON.parse(close.body as string)).toEqual({ state: 'closed', state_reason: 'completed' });
  const isList = ({ method, url }: Logged) => method === 'GET' && /\/issues\?/.test(url) && url.includes('state=open');
  const lists = requestLog(requests.log).filter(isList).length;
  await vi.waitFor(
    () => {
      if (requestLog(requests.log).filter(isList).length < lists + 3) {
        throw new Error('too few refreshes');
      }
    },
    { timeout: 10_000 },
  );
  const closed = requestLog(requests.log)
    .filter(isClose)
    .map(request => request.url.replace(/.*\/issues\//, '#'));
  expect(closed).not.toContain('#140');
  expect(closed).not.toContain('#90');
});

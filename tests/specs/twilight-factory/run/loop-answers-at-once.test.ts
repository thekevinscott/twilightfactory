/** tf's loop answers reads on its socket from what it already has, without waiting on GitHub (#1352). */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
import { askLoop, serveActiveSession } from '../../../../packages/twilight-factory/src/active-session.ts';

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

// A GitHub whose queue answers the first read at once and every later one after 20s.
const slowGitHub = <T>(first: T) => {
  let reads = 0;
  return () => {
    reads += 1;
    return reads === 1 ? Promise.resolve(first) : sleep(20_000, first, { ref: false });
  };
};

const within = (ms: number, repo: string, pathname: string) => Promise.race([askLoop(repo, 'GET', pathname), sleep(ms, 'no answer', { ref: false })]);

/** The loop's answer used to wait on GitHub's queue, past the mod's wait, and tf said its running loop did not answer (#1352). With GitHub taking 20s, both reads must answer within a second. */
test("tf's running loop answers state and status reads within a second while GitHub is slow", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/loop-answers-at-once';
  servers.push(serveActiveSession(repo, { state: slowGitHub<object>({ build: 1 }), status: slowGitHub(['State: STOP']) }));
  await expect
    .poll(() =>
      askLoop(repo, 'GET', '/state').then(
        ({ body }) => body,
        () => undefined,
      ),
    )
    .toMatchObject({ build: 1 });
  await expect
    .poll(() =>
      askLoop(repo, 'GET', '/status').then(
        ({ body }) => body,
        () => undefined,
      ),
    )
    .toMatchObject({ lines: ['State: STOP'] });
  expect(await within(1000, repo, '/state')).toMatchObject({ status: 200, body: { build: 1 } });
  expect(await within(1000, repo, '/status')).toMatchObject({ status: 200, body: { lines: ['State: STOP'] } });
}, 30_000);

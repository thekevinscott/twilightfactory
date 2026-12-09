/** tf's loop answers state reads without waiting on a slow build (#1231). */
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

/** A snapshot built per read took 13s at times, past the mod's 10s wait, and the pane said tf crashed (#1231). With the second build hung, the read still answers with the first snapshot within 8s. */
test("tf's loop answers a state read with its last snapshot while a new one is slow to build", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/state-deadline';
  let builds = 0;
  const state = () => {
    builds += 1;
    return builds === 1
      ? Promise.resolve({ build: 1 })
      : new Promise<object>(() => {
          /* a build that hangs */
        });
  };
  servers.push(serveActiveSession(repo, { state, status: async () => [] }));
  await expect
    .poll(() =>
      askLoop(repo, 'GET', '/state').then(
        ({ body }) => body,
        () => undefined,
      ),
    )
    .toMatchObject({ build: 1 });
  const answer = await Promise.race([askLoop(repo, 'GET', '/state').then(({ body }) => body), sleep(8000, 'no answer within 8s')]);
  expect(answer).toEqual({ build: 1, builtAt: expect.any(String), warnings: [] });
}, 20_000);

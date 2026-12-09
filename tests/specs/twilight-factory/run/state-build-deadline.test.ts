/** tf's loop gives up on a state build that takes too long (#1237). */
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

/** A build that never finished was joined by every later read, and the pane showed the old snapshot forever (#1237). The read answers with the last snapshot and a deadline warning, not a failed read (#1352), and the next read builds afresh. */
test("tf's loop drops a state build that passes its deadline, reports it, and builds afresh on the next read", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/state-build-deadline';
  let builds = 0;
  const state = () => {
    builds += 1;
    if (builds === 2) {
      return new Promise<object>(() => {
        /* a build that hangs */
      });
    }
    return Promise.resolve({ build: builds });
  };
  servers.push(serveActiveSession(repo, { state, status: async () => [] }, { buildMs: 1000 }));
  await expect
    .poll(() =>
      askLoop(repo, 'GET', '/state').then(
        ({ body }) => body,
        () => undefined,
      ),
    )
    .toMatchObject({ build: 1 });
  await askLoop(repo, 'GET', '/state');
  await sleep(1500);
  const hung = await askLoop(repo, 'GET', '/state');
  expect(hung.status).toBe(200);
  expect(hung.body).toMatchObject({ build: 1, warnings: [expect.objectContaining({ kind: 'deadline', text: expect.stringMatching(/deadline/) })] });
  await expect.poll(() => askLoop(repo, 'GET', '/state').then(({ body }) => body)).toMatchObject({ build: 3, warnings: [] });
}, 20_000);

/**
 * tf's loop answers on a localhost HTTP port with the same handler as its unix socket, so the review site's Vite server can proxy /api to it (#1959).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import * as activeSession from '../../../../packages/twilight-factory/src/active-session.ts';

const { askLoop, serveActiveSession } = activeSession;

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

/** The same routes answer on the socket and on the HTTP port, and an unknown route is a 404 on both (#1959). */
test("tf's loop answers on an HTTP port with the same routes as its socket", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/loop-http';
  servers.push(serveActiveSession(repo, { state: async () => ({ open: 3 }), status: async () => ['one line'] }));
  await expect
    .poll(() =>
      askLoop(repo, 'GET', '/status').then(
        ({ body }) => body,
        () => undefined,
      ),
    )
    .toMatchObject({ lines: ['one line'] });

  const { loopUrl } = activeSession as unknown as { loopUrl?: (repo: string) => string };
  expect(loopUrl).toBeTypeOf('function');
  const url = loopUrl?.(repo) ?? '';
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  await expect
    .poll(() =>
      fetch(`${url}status`).then(
        answer => answer.json(),
        () => undefined,
      ),
    )
    .toMatchObject({ lines: ['one line'] });
  const missing = await fetch(`${url}nothing`);
  expect(missing.status).toBe(404);
}, 20_000);

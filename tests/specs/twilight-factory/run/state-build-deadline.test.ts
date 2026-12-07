import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { askLoop, serveActiveSession } from '../../../../packages/twilight-factory/src/active-session.ts';

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) { server.close(); }
});

// #1237: a snapshot build that never finished was joined by every later read, and the pane showed the old snapshot.
test("tf's loop drops a state build that passes its deadline, reports it, and builds afresh on the next read", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/state-build-deadline';
  let builds = 0;
  const state = () => {
    builds += 1;
    if (builds === 2) { return new Promise<object>(() => { /* a build that hangs */ }); }
    return Promise.resolve({ build: builds });
  };
  servers.push(serveActiveSession(repo, { state, status: async () => [] }, { buildMs: 1000 }));
  await expect.poll(() => askLoop(repo, 'GET', '/state').then(({ body }) => body, () => undefined)).toEqual({ build: 1, builtAt: expect.any(String), warnings: [] });
  const hung = await askLoop(repo, 'GET', '/state');
  expect(hung.status).toBe(500);
  expect(String(hung.body.error)).toMatch(/deadline/);
  const next = await askLoop(repo, 'GET', '/state');
  expect(next).toEqual({ status: 200, body: { build: 3, builtAt: expect.any(String), warnings: [] } });
}, 20_000);

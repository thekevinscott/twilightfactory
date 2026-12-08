import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { askLoop, serveActiveSession } from '../../../../packages/twilight-factory/src/active-session.ts';

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

// #1238: a read may answer with an earlier snapshot, so the answer says when it was built.
test("tf's loop answers a state read with the time its snapshot was built", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/state-built-at';
  servers.push(serveActiveSession(repo, { state: async () => ({ build: 1 }), status: async () => [] }));
  const before = Date.now();
  await expect
    .poll(() =>
      askLoop(repo, 'GET', '/state').then(
        ({ body }) => body,
        () => undefined,
      ),
    )
    .toMatchObject({ build: 1 });
  const { body: answer } = await askLoop(repo, 'GET', '/state');
  const builtAt = Date.parse(String(answer.builtAt));
  expect(builtAt).toBeGreaterThanOrEqual(before - 1000);
  expect(builtAt).toBeLessThanOrEqual(Date.now());
});

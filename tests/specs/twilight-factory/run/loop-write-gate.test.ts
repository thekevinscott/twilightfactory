/**
 * tf's loop takes writes on its localhost port only from the review site's own user (#2148). Anyone who reaches that
 * port, or the review site that proxies to it, could otherwise close issues or start agents under the bot's token. The
 * loop's Unix socket, which only its user can open, hands out the key, and the port takes a write only with it.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { askLoop, loopUrl, serveActiveSession } from '../../../../packages/twilight-factory/src/active-session.ts';

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

/**
 * A write on the port without the key is refused and changes nothing. The same write over the socket goes through, as
 * the mod's do, and on the port it goes through with the key the socket gives in a cookie. The port never gives the key.
 */
test("tf's loop takes a write on its port only with the key its socket gives", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  process.env.GH_TOKEN = 'gho_write_gate';
  const repo = 'thekevinscott/loop-write-gate';
  const ran: string[] = [];
  servers.push(
    serveActiveSession(repo, {
      state: async () => ({}),
      status: async () => [],
      runAgent: async name => {
        ran.push(name);
        return { name };
      },
    }),
  );
  const url = loopUrl(repo);
  const run = (name: string, headers: Record<string, string> = {}) =>
    fetch(`${url}agents/run?name=${name}`, { method: 'POST', headers }).then(response => response.status);
  await expect.poll(() => run('stranger').catch(() => undefined)).toBe(403);
  expect(ran).toEqual([]);

  const own = await askLoop(repo, 'POST', '/agents/run?name=mod');
  expect(own.status).toBe(200);

  const { status, body } = await askLoop(repo, 'GET', '/key');
  expect(status).toBe(200);
  expect(body.key).toMatch(/^[0-9a-f]{32,}$/);
  expect(await run('site', { cookie: `tf-review=${body.key}` })).toBe(200);
  expect(await run('guess', { cookie: `tf-review=${'0'.repeat(64)}` })).toBe(403);
  expect(ran).toEqual(['mod', 'site']);

  expect((await fetch(`${url}key`)).status).toBe(404);
}, 20_000);

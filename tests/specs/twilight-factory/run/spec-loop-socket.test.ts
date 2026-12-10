/** A spec's own tf loop leaves its socket to the loop that replaces it (#2298). */
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';

const sockets = (folder: string) => readdirSync(folder).filter(name => name.endsWith('.sock'));

/**
 * A spec that changes GitHub removes its loop's socket and starts a new loop on it. A running loop takes back a socket
 * nobody answers on within 5s (#1635), so the old loop could take it first, the new loop then saw it answer and
 * exited, and the mod kept reading the old fixture until its pane timed out (#2298). A spec's loop takes back no socket.
 */
test("A spec's loop does not take back a socket the spec removed", async () => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('chat-context/repo', log), GH_TOKEN: 'gho_spec_loop' });
  const folder = path.join(env.XDG_RUNTIME_DIR ?? '', 'twilightfactory');
  for (const socket of sockets(folder)) {
    rmSync(path.join(folder, socket));
  }
  await sleep(7000);
  expect(sockets(folder)).toEqual([]);
}, 30_000);

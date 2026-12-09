/**
 * A spec that says GitHub changed starts a new loop on the new fixture. The screen's reads must reach a loop all the
 * way through that swap, or the pane draws "tf's loop did not answer" and any spec reading the screen then flakes
 * (#2410, #2415).
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';

// Connects to the socket every 10ms until its stdin closes, then prints how many connects worked and which failed.
const PROBE = `
const net = require('node:net');
const file = process.argv[1];
const tally = { ok: 0, failed: [] };
let open = true;
process.stdin.on('end', () => { open = false; });
process.stdin.resume();
const next = () => {
  if (!open) {
    process.stdout.write(JSON.stringify(tally));
    return;
  }
  const socket = net.connect(file);
  socket.once('connect', () => { tally.ok += 1; socket.destroy(); setTimeout(next, 10); });
  socket.once('error', error => { tally.failed.push(error.code); setTimeout(next, 10); });
};
next();
`;

/** Every connect to the loop's socket while a spec swaps its GitHub fixture finds a loop that answers: no read lands in a gap between the old loop and the new one (#2415). */
test('A read of the loop during a GitHub refresh always finds a loop', async () => {
  const cwd = gitRepo();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/progress', log), GH_TOKEN: 'gho_state' });
  const sockets = path.join(env.XDG_RUNTIME_DIR ?? '', 'twilightfactory');
  const [socket] = readdirSync(sockets).filter(file => file.endsWith('.sock'));
  const probe = spawn(process.execPath, ['-e', PROBE, path.join(sockets, socket ?? '')], { stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  probe.stdout.on('data', chunk => {
    out += chunk;
  });
  const exited = once(probe, 'exit');
  await sleep(200);
  githubChanged(log);
  await sleep(200);
  probe.stdin.end();
  await exited;
  const tally = JSON.parse(out) as { ok: number; failed: string[] };
  expect(tally.ok).toBeGreaterThan(0);
  expect(tally.failed).toEqual([]);
});

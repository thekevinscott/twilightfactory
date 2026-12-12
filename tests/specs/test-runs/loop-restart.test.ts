/**
 * A spec that says GitHub changed starts a new loop on the new fixture. The screen's reads must reach a loop all the
 * way through that swap, or the pane draws "tf's loop did not answer" and any spec reading the screen then flakes
 * (#2410, #2415). The review site reads the loop over its TCP port instead, so the port must not drop either. Past the
 * old loop's socket check, only the new loop runs (#2180).
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

// Connects to the socket, or to the port when it is a number, every 10ms until its stdin closes, and prints a line
// per connect: "ok", or the code it failed with.
const PROBE = `
const net = require('node:net');
const target = process.argv[1];
let open = true;
process.stdin.on('end', () => { open = false; });
process.stdin.resume();
const next = () => {
  if (!open) {
    return;
  }
  const socket = /^\\d+$/.test(target) ? net.connect(Number(target), process.argv[2]) : net.connect(target);
  socket.once('connect', () => { process.stdout.write('ok\\n'); socket.destroy(); setTimeout(next, 10); });
  socket.once('error', error => { process.stdout.write(\`\${error.code}\\n\`); setTimeout(next, 10); });
};
next();
`;

// A loop on the fixture whose open tests run reports progress, its repo, and the path of the socket the commands read it on.
const loopOn = async () => {
  const cwd = gitRepo();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/progress', log), GH_TOKEN: 'gho_state' });
  const sockets = path.join(env.XDG_RUNTIME_DIR ?? '', 'twilightfactory');
  const [socket] = readdirSync(sockets).filter(file => file.endsWith('.sock'));
  return { cwd, log, socket: path.join(sockets, socket ?? '') };
};

// Where the link points, or nothing once the process or descriptor has gone.
const linkOf = (file: string) => {
  try {
    return readlinkSync(file);
  } catch {
    return '';
  }
};

// The localhost ports the process listens on, found by its socket inodes in /proc/net/tcp.
const portsOf = (pid: string) => {
  const inodes = new Set(readdirSync(`/proc/${pid}/fd`).map(fd => /^socket:\[(?<inode>\d+)\]$/.exec(linkOf(`/proc/${pid}/fd/${fd}`))?.groups?.inode));
  return readFileSync('/proc/net/tcp', 'utf8')
    .split('\n')
    .slice(1)
    .map(line => line.trim().split(/\s+/))
    .filter(fields => fields[3] === '0A' && fields[1]?.startsWith('0100007F:') && inodes.has(fields[9]))
    .map(fields => Number.parseInt(fields[1]?.split(':')[1] ?? '', 16));
};

// Probes `target` from a process of its own, so the probe runs on while githubChanged blocks this one. `connects(n)`
// settles once the probe has tried `n` connects in all, and `stop` returns how many worked and which failed.
const probe = (target: string) => {
  const child = spawn(process.execPath, ['-e', PROBE, target, '127.0.0.1'], { stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  const lines = () => out.split('\n').filter(Boolean);
  child.stdout.on('data', chunk => {
    out += chunk;
  });
  const exited = once(child, 'exit');
  const connects = (n: number) =>
    vi.waitFor(
      () => {
        if (lines().length < n) {
          throw new Error(`the probe tried ${lines().length} of ${n} connects`);
        }
      },
      { timeout: 15_000, interval: 10 },
    );
  const stop = async () => {
    child.stdin.end();
    await exited;
    return { ok: lines().filter(line => line === 'ok').length, failed: lines().filter(line => line !== 'ok') };
  };
  return { connects, seen: () => lines().length, stop };
};

/** Every connect to the loop's socket while a spec swaps its GitHub fixture finds a loop that answers: no read lands in a gap between the old loop and the new one (#2415). */
test.skip('A read of the loop during a GitHub refresh always finds a loop', async () => {
  const { log, socket } = await loopOn();
  const { connects, seen, stop } = probe(socket);
  await connects(1);
  githubChanged(log);
  // The swap is done when githubChanged returns; 20 more connects, about 200ms, read the socket past it.
  await connects(seen() + 20);
  const tally = await stop();
  expect(tally.ok).toBeGreaterThan(0);
  expect(tally.failed).toEqual([]);
});

/** The review site reads the loop over the port its socket's path names. Through a GitHub refresh every connect there finds a loop, and the first read after it answers from the new loop's fixture (#2415). */
test.skip("The loop's port answers through a GitHub refresh, and from the new fixture right after it", async () => {
  const { cwd, log } = await loopOn();
  const [pid = ''] = loopsIn(cwd);
  const ports = portsOf(pid);
  expect(ports).toHaveLength(1);
  const [port = 0] = ports;
  const url = `http://127.0.0.1:${port}/state`;
  const progress = () =>
    fetch(url)
      .then(async response => ((await response.json()) as { main: { progress?: unknown } }).main.progress)
      .catch((error: unknown) => ({ unreachable: String(error) }));
  // The loop copies the run's check runs into its store shortly after it starts (#3395).
  await expect.poll(progress, { timeout: 30_000, interval: 200 }).toMatchObject({ done: 55, total: 200 });
  const { connects, stop } = probe(String(port));
  await connects(1);
  proxyEnv('state/progress-none', log);
  expect(await progress()).toBeUndefined();
  const tally = await stop();
  expect(tally.ok).toBeGreaterThan(0);
  expect(tally.failed).toEqual([]);
});

// The `tf run` processes working in `cwd`.
const loopsIn = (cwd: string) =>
  readdirSync('/proc')
    .filter(pid => /^\d+$/.test(pid))
    .filter(pid => {
      try {
        return readlinkSync(`/proc/${pid}/cwd`) === cwd && readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').at(-2) === 'run';
      } catch {
        return false;
      }
    });

/**
 * The old loop, left running beside the new one, found its socket gone and took the path back before the new loop
 * listened. The new loop then saw a loop answering and exited, so once the old one was killed the mod's pane said
 * "tf's loop did not answer" (#2180). Past the old loop's check of its socket, every 5 seconds, the new loop still runs.
 * The swap returns only once the old loop's check has let go of the shared port, and settles once the old loop has exited.
 */
test.skip('The new loop keeps running once a spec says GitHub changed', async () => {
  const cwd = gitRepo();
  const { log } = await proxyRequests();
  startLoop(cwd, { ...process.env, ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_harness' });
  const before = new Set(loopsIn(cwd));
  await githubChanged(log);
  expect(loopsIn(cwd).filter(pid => !before.has(pid))).toHaveLength(1);
}, 60_000);

// Opens `n` connections to the port, each sending a read of the loop's state, and settles each with the status line it
// got back, or the code its connection failed with.
const reads = (port: number, n: number) =>
  Array.from(
    { length: n },
    () =>
      new Promise<string>(resolve => {
        let out = '';
        const socket = connect(port, '127.0.0.1', () => {
          socket.write('GET /state HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
        });
        socket.on('data', chunk => {
          out += chunk;
        });
        socket.on('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? String(error)));
        socket.on('end', () => resolve(out.split('\r\n')[0] ?? ''));
      }),
  );

/**
 * A connect the kernel has finished but the old loop has not yet accepted waits in that loop's queue. When the old loop
 * lets go of the shared port, the kernel reset those connections, so a read landing just then failed with ECONNRESET
 * (#3288). They must move to the new loop instead. The old loop is paused here so the connects pile up in its queue.
 */
test.skip("Connects queued on the old loop's port are answered by the new loop", async () => {
  const { cwd, log } = await loopOn();
  const [pid = ''] = loopsIn(cwd);
  const [port = 0] = portsOf(pid);
  process.kill(Number(pid), 'SIGSTOP');
  const queued = reads(port, 5);
  await vi.waitFor(() => expect(queuedOn(port)).toBe(5), { timeout: 5000, interval: 20 });
  await githubChanged(log);
  expect(await Promise.all(queued)).toEqual(Array.from({ length: 5 }, () => 'HTTP/1.1 200 OK'));
}, 60_000);

// How many connections to the port the kernel has finished, and so wait in a listener's queue or are taken.
const queuedOn = (port: number) => {
  const local = `0100007F:${port.toString(16).toUpperCase().padStart(4, '0')}`;
  return readFileSync('/proc/net/tcp', 'utf8')
    .split('\n')
    .slice(1)
    .map(line => line.trim().split(/\s+/))
    .filter(fields => fields[1] === local && fields[3] === '01').length;
};

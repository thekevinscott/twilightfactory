/**
 * Each repository's loop keeps its localhost port to itself. The review site reads a loop over the port its socket's
 * path names, so a second listener on that port would answer it for the wrong repository (#2415).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { request, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const socketIn = (runtime: string, repo: string) => path.join(runtime, 'twilightfactory', `${repo.replaceAll(/[^A-Za-z0-9]+/g, '-')}.sock`);

// Asks the loop over its socket, so its port has been bound or refused by the time this resolves.
const answered = (socketPath: string) =>
  new Promise<boolean>(resolve => {
    request({ socketPath, path: '/settings' }, res => {
      res.resume();
      resolve(true);
    })
      .on('error', () => resolve(false))
      .end();
  });

// A plain `tf run`, as a real repository's, not the harness's startLoop, which sets its loops up to share a port.
const runLoop = (repo: string, runtime: string) => {
  const loop = spawn(cli[0], [...cli.slice(1), 'run'], {
    cwd: gitRepo(repo),
    env: { ...process.env, ...proxyEnv('chat-context/repo'), GH_TOKEN: 'gho_loop_port', XDG_RUNTIME_DIR: runtime },
    stdio: 'ignore',
  });
  onTestFinished(() => {
    loop.kill('SIGKILL');
  });
  return String(loop.pid);
};

const tcpListeners = () =>
  readFileSync('/proc/net/tcp', 'utf8')
    .split('\n')
    .slice(1)
    .map(line => line.trim().split(/\s+/))
    .filter(fields => fields[3] === '0A');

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
  return tcpListeners()
    .filter(fields => fields[1]?.startsWith('0100007F:') && inodes.has(fields[9]))
    .map(fields => Number.parseInt(fields[1]?.split(':')[1] ?? '', 16));
};

const listeners = (port: number) => {
  const local = `0100007F:${port.toString(16).toUpperCase().padStart(4, '0')}`;
  return tcpListeners().filter(fields => fields[1] === local).length;
};

// Listens on the port with SO_REUSEPORT, as a loop set up to share would, and resolves to the error code or 'listening'.
const shareAttempt = (port: number) =>
  new Promise<string>(resolve => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? String(error)));
    server.listen({ port, host: '127.0.0.1', reusePort: true }, () => {
      onTestFinished(() => {
        server.close();
      });
      resolve('listening');
    });
  });

/** A plain `tf run` loop holds its port alone: a listener that asks to share it is refused, so the port only ever answers for one repository (#2415). */
test.skip("A repository's loop never shares its port", { timeout: 45_000 }, async () => {
  const repo = 'thekevinscott/twilightfactory';
  const runtime = mkdtempSync(path.join(tmpdir(), 'tf-ports-'));
  const pid = runLoop(repo, runtime);
  await expect.poll(() => answered(socketIn(runtime, repo)), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => portsOf(pid), { timeout: 15_000 }).toHaveLength(1);
  const [port = 0] = portsOf(pid);
  expect(await shareAttempt(port)).toBe('EADDRINUSE');
  expect(listeners(port)).toBe(1);
});

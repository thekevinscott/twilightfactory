/**
 * Each repository's loop keeps its localhost port to itself. The review site reads a loop over the port its socket's
 * path names, so two loops on one port would answer it for the wrong repository (#2415).
 */
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { portFor } from '../../../../packages/twilight-factory/src/loop-port.ts';

const socketIn = (runtime: string, repo: string) => path.join(runtime, 'twilightfactory', `${repo.replaceAll(/[^A-Za-z0-9]+/g, '-')}.sock`);

// Two runtime folders whose sockets, for repos `a` and `b`, name the same port, as two repositories' can by chance.
const collidingRuntimes = (a: string, b: string) => {
  const base = mkdtempSync(path.join(tmpdir(), 'tf-ports-'));
  const ports = new Map<number, string>();
  for (let i = 0; i < 300; i += 1) {
    ports.set(portFor(socketIn(path.join(base, `a${i}`), a)), path.join(base, `a${i}`));
  }
  for (let j = 0; j < 100_000; j += 1) {
    const runtime = path.join(base, `b${j}`);
    const port = portFor(socketIn(runtime, b));
    const other = ports.get(port);
    if (other !== undefined) {
      mkdirSync(other);
      mkdirSync(runtime);
      return { first: other, second: runtime, port };
    }
  }
  throw new Error('no two runtime folders share a port');
};

// Asks the loop over its socket, so its port has been bound or refused by the time this resolves.
const answered = (socketPath: string) =>
  new Promise<number>((resolve, reject) => {
    request({ socketPath, path: '/settings' }, res => {
      res.resume();
      resolve(res.statusCode ?? 0);
    })
      .on('error', reject)
      .end();
  });

const listeners = (port: number) => {
  const local = ` 0100007F:${port.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 0A `;
  return readFileSync('/proc/net/tcp', 'utf8')
    .split('\n')
    .filter(line => line.includes(local)).length;
};

/** Two `tf run` loops for different repositories whose sockets name the same port: the second never listens beside the first, so the port only ever answers for one repository (#2415). */
test('Loops of two repositories never share a port', async () => {
  const a = 'thekevinscott/twilightfactory';
  const b = 'thekevinscott/other';
  const { first, second, port } = collidingRuntimes(a, b);
  startLoop(gitRepo(a), { ...process.env, ...proxyEnv('chat-context/repo'), GH_TOKEN: 'gho_port_a', XDG_RUNTIME_DIR: first });
  startLoop(gitRepo(b), { ...process.env, ...proxyEnv('chat-context/repo'), GH_TOKEN: 'gho_port_b', XDG_RUNTIME_DIR: second });
  await answered(socketIn(first, a));
  await answered(socketIn(second, b));
  expect(listeners(port)).toBe(1);
});

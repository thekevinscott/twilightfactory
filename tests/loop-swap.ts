import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { portFor } from '../packages/twilight-factory/src/loop-port.ts';

// How the harness hands a spec's loop over to a new one with no gap on its socket or its port (#2415).

// The port a loop in `cwd` names from its socket in `sockets`, or none when its origin is no GitHub repo.
export const harnessPort = (cwd: string, sockets: string) => {
  const origin = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8' }).stdout.trim();
  const repo = /github\.com[:/](?<repo>.+?)(?:\.git)?$/.exec(origin)?.groups?.repo;
  return repo === undefined ? undefined : portFor(path.join(sockets, `${repo.replaceAll(/[^A-Za-z0-9]+/g, '-')}.sock`));
};

const hex = (port: number) => port.toString(16).toUpperCase().padStart(4, '0');

// How many sockets listen on the port now, or none known without /proc.
export const listeners = (port: number) => {
  const line = ` 0100007F:${hex(port)} 00000000:0000 0A `;
  return existsSync('/proc/net/tcp')
    ? readFileSync('/proc/net/tcp', 'utf8')
        .split('\n')
        .filter(entry => entry.includes(line)).length
    : undefined;
};

// startLoop is synchronous, so its waits run in a child that polls the state and exits once it holds, or are cut at 15s.
const waitSync = (script: string, ...args: string[]) => spawnSync(process.execPath, ['-e', script, ...args], { timeout: 15_000 });

const LISTENERS = `
const { existsSync, readFileSync } = require('node:fs');
const [line, least, most] = process.argv.slice(1);
const fits = () => {
  if (!existsSync('/proc/net/tcp')) return true;
  const n = readFileSync('/proc/net/tcp', 'utf8').split('\\n').filter(entry => entry.includes(line)).length;
  return n >= Number(least) && n <= Number(most);
};
if (!fits()) setInterval(() => fits() && process.exit(0), 50);
`;

// Waits until the port's listeners number from `least` to `most`: loops share it while one hands it to the next.
const waitForListeners = (port: number, least: number, most = Number.MAX_SAFE_INTEGER) =>
  waitSync(LISTENERS, ` 0100007F:${hex(port)} 00000000:0000 0A `, String(least), String(most));

// Hard-links the socket and renames it over each target, so a read there finds the old loop or the new one, never no file.
export const swapIn = (socket: string, targets: (string | undefined)[]) => {
  const others = new Set(targets.filter((target): target is string => target !== undefined && target !== socket));
  for (const target of others) {
    const staged = `${target}.next`;
    rmSync(staged, { force: true });
    linkSync(socket, staged);
    renameSync(staged, target);
  }
};

// The socket needs only git, not the proxy this blocks.
const SOCKET = `
const { existsSync, readdirSync } = require('node:fs');
const [folder] = process.argv.slice(1);
const listens = () => existsSync(folder) && readdirSync(folder).some(name => name.endsWith('.sock'));
if (!listens()) setInterval(() => listens() && process.exit(0), 50);
`;

// Waits for a new loop's socket in `listening`, then swaps it in over the commands' one in `sockets` and over
// `previous`, the old loop's, once both share `port`. A spec may have killed the old loop, so `live` says whether it still
// listened before the new one started; a dead one is never waited on. Returns the socket and the port, or no socket
// when none listened.
export const handOver = (listening: string, sockets: string, previous: string | undefined, port: number | undefined, live = previous !== undefined) => {
  waitSync(SOCKET, listening);
  const [file] = existsSync(listening) ? readdirSync(listening).filter(name => name.endsWith('.sock')) : [];
  if (file === undefined) {
    return { socket: undefined, port };
  }
  const socket = path.join(listening, file);
  const shared = port ?? portFor(socket);
  const handing = previous !== undefined && live;
  waitForListeners(shared, handing ? 2 : 1);
  swapIn(socket, [path.join(sockets, file), previous]);
  if (handing) {
    waitForListeners(shared, 0, 1);
  }
  return { socket, port: shared };
};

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

const LISTENERS =
  '[ -r /proc/net/tcp ] || exit 0; for _ in $(seq 150); do n=$(grep -c " 0100007F:$1 00000000:0000 0A " /proc/net/tcp); [ "$n" $2 ] && exit 0; sleep 0.1; done; exit 1';

// Waits until the port's listeners pass `test`, such as `-ge 2`: loops share it while one hands it to the next.
export const waitForListeners = (port: number, test: string) => spawnSync('sh', ['-c', LISTENERS, 'sh', hex(port), test]);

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

// Synchronous, so a sync caller can wait too. The socket needs only git, not the proxy this blocks.
const SOCKET = 'for _ in $(seq 150); do ls "$1"/*.sock >/dev/null 2>&1 && exit 0; sleep 0.1; done; exit 1';

// Waits for a new loop's socket in `listening`, then swaps it in over the commands' one in `sockets` and over
// `previous`, the old loop's, once both share `port`. A spec may have killed the old loop, so `live` says whether it still
// listened before the new one started; a dead one is never waited on. Returns the socket and the port, or no socket
// when none listened.
export const handOver = (listening: string, sockets: string, previous: string | undefined, port: number | undefined, live = previous !== undefined) => {
  spawnSync('sh', ['-c', SOCKET, 'sh', listening]);
  const [file] = existsSync(listening) ? readdirSync(listening).filter(name => name.endsWith('.sock')) : [];
  if (file === undefined) {
    return { socket: undefined, port };
  }
  const socket = path.join(listening, file);
  const shared = port ?? portFor(socket);
  const handing = previous !== undefined && live;
  waitForListeners(shared, `-ge ${handing ? 2 : 1}`);
  swapIn(socket, [path.join(sockets, file), previous]);
  if (handing) {
    waitForListeners(shared, '-le 1');
  }
  return { socket, port: shared };
};

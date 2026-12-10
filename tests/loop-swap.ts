import { spawnSync } from 'node:child_process';
import { linkSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { portFor } from '../packages/twilight-factory/src/loop-port.ts';

// How the harness hands a spec's loop over to a new one with no gap on its socket or its port (#2415).

// The port a loop in `cwd` names from its socket in `sockets`, or none when its origin is no GitHub repo.
export const harnessPort = (cwd: string, sockets: string) => {
  const origin = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8' }).stdout.trim();
  const repo = /github\.com[:/](?<repo>.+?)(?:\.git)?$/.exec(origin)?.groups?.repo;
  return repo === undefined ? undefined : portFor(path.join(sockets, `${repo.replaceAll(/[^A-Za-z0-9]+/g, '-')}.sock`));
};

const LISTENERS =
  '[ -r /proc/net/tcp ] || exit 0; for _ in $(seq 150); do n=$(grep -c " 0100007F:$1 00000000:0000 0A " /proc/net/tcp); [ "$n" $2 ] && exit 0; sleep 0.1; done; exit 1';

// Waits until the port's listeners pass `test`, such as `-ge 2`: loops share it while one hands it to the next.
export const waitForListeners = (port: number, test: string) =>
  spawnSync('sh', ['-c', LISTENERS, 'sh', port.toString(16).toUpperCase().padStart(4, '0'), test]);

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

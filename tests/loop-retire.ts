import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';

// A symlink's target, or '' once its process has closed it.
const link = (file: string) => {
  try {
    return readlinkSync(file);
  } catch {
    return '';
  }
};

// A process that is exiting refuses its fd folder (EACCES), and holds no reads by then.
const fdsOf = (pid: number) => {
  try {
    return readdirSync(`/proc/${pid}/fd`);
  } catch {
    return [];
  }
};

// The spec image has no `ss`, so this reads /proc: each unix socket on a path in `sockets`, as its state and inode.
const socketsIn = (sockets: string) =>
  readFileSync('/proc/net/unix', 'utf8')
    .split('\n')
    .map(line => line.trim().split(/\s+/))
    .filter(([, , , , , , , file]) => file?.startsWith(`${sockets}/`))
    .map(([, , , , , state, inode]) => ({ state, inode }));

// A read the loop took is a connected socket of its. One still in its listener's backlog is not accepted yet: it shows
// as connecting, with no inode.
const holdsReads = (pid: number, sockets: string) => {
  const fds = `/proc/${pid}/fd`;
  const inodes = new Set(fdsOf(pid).map(fd => /^socket:\[(?<inode>\d+)\]$/.exec(link(path.join(fds, fd)))?.groups?.inode));
  return socketsIn(sockets).some(({ state, inode }) => (state === '03' && inodes.has(inode)) || (state === '02' && inode === '0'));
};

// Kills a spec's replaced loop once it has answered the reads it already took, such as the mod's (#2301), or after 10s.
export const retire = async (loop: ChildProcess, sockets: string) => {
  await vi
    .waitFor(
      () => {
        if (loop.pid !== undefined && holdsReads(loop.pid, sockets)) {
          throw new Error('the replaced loop still holds reads');
        }
      },
      { timeout: 10_000, interval: 50 },
    )
    .catch(() => undefined);
  const exit = loop.exitCode === null && loop.signalCode === null ? once(loop, 'exit') : undefined;
  loop.kill('SIGKILL');
  await exit;
};

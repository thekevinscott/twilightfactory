import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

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

// A read the loop took is a connected socket of its on a path in `sockets`. The spec image has no `ss`, so this reads /proc.
const holdsReads = (pid: number, sockets: string) => {
  const fds = `/proc/${pid}/fd`;
  const inodes = new Set(fdsOf(pid).map(fd => /^socket:\[(?<inode>\d+)\]$/.exec(link(path.join(fds, fd)))?.groups?.inode));
  return readFileSync('/proc/net/unix', 'utf8')
    .split('\n')
    .map(line => line.trim().split(/\s+/))
    .some(([, , , , , state, inode, file]) => state === '03' && inodes.has(inode) && file?.startsWith(`${sockets}/`));
};

const drain = async (loop: ChildProcess, sockets: string, tries = 200): Promise<void> => {
  if (tries === 0 || loop.pid === undefined || !holdsReads(loop.pid, sockets)) {
    return;
  }
  await sleep(50);
  return drain(loop, sockets, tries - 1);
};

// Kills a spec's replaced loop once it has answered the reads it already took, such as the mod's (#2301), or after 10s.
// A read still in its socket's backlog holds no socket of the loop's yet, so the loop gets a second to take it.
export const retire = async (loop: ChildProcess, sockets: string) => {
  await sleep(1000);
  await drain(loop, sockets);
  const exit = loop.exitCode === null && loop.signalCode === null ? once(loop, 'exit') : undefined;
  loop.kill('SIGKILL');
  await exit;
};
